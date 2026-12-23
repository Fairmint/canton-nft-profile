// SPDX-License-Identifier: Apache-2.0

/**
 * The Milestone 1 evidence run of the reference package, against any ledger that has the `NftProfileReference-v01` DAR:
 *
 * 0. Find the registry's rules, if any, check the collection ids (valid, as `NftRules_DeclareCollection` requires, and
 *    distinct), and ask the participant which versions of `NftProfileReference-v01` and of the V2 transfer-instruction
 *    interface package it would run for the four parties, on the rules' synchronizer when they exist. Refuse a
 *    reference version older than `REFERENCE_PACKAGE_MIN_VERSION`, an interface version other than exactly
 *    `TRANSFER_INSTRUCTION_V2_VERSION`, rules on another synchronizer than the run's, and, when the caller pins the run
 *    to a plan's answer (`EvidenceOptions.packages` and `synchronizerId`), any other answer. Every submission of the
 *    run is pinned to those package ids and to that synchronizer, and the report names them. Nothing is written before
 *    these checks pass.
 * 1. Make sure the registry's `NftRules` exists, with one transferable and one soulbound collection declared
 *    (`NftRules_DeclareCollection`). A rules contract or collection that is already there is reused, so the run can
 *    repeat.
 * 2. The registry offers holder A one transferable and one soulbound item (`NftRules_OfferMint`), each with a fresh random
 *    token id.
 * 3. Holder A accepts both offers.
 * 4. Holder A transfers the transferable item to holder B, and holder B accepts.
 * 5. Holder A tries to transfer the soulbound item to holder B. The registry's transfer factory refuses, and the ledger
 *    refuses the same transfer submitted directly: both refusals are recorded.
 *
 * Steps 3 to 5 are a generic token-standard wallet: each holder knows only the registry's off-ledger API and its own
 * Ledger API connection. It finds its instructions and holdings through the CIP-0112 (V2) interfaces, and exercises
 * `TransferInstruction_Accept` and `TransferFactory_Transfer` with exactly the choice context and disclosed contracts
 * the registry returned, except that holder A leaves out holder B's pre-approval (`withoutPreapproval`). The wallet's
 * code names no reference template. Its submissions are pinned like the rest of the run, to the reference and
 * transfer-instruction interface package ids and the run's synchronizer, so the report names the code every step ran;
 * the evidence does not show which packages a wallet's participant would pick on its own.
 *
 * `planEvidence` runs step 0 and reads what step 1 would do, without writing: a machine-readable plan.
 *
 * The result is JSON: the packages and the synchronizer the run was pinned to, each step's update id and contract ids,
 * the created-event blobs of the minted items, and a reviewer pack (the blobs of the items still active at the end)
 * that `verifyReviewerPack` checks with `Nft_PublicFetch`.
 *
 * This module uses only `fetch` and `crypto.randomUUID`.
 */

import {
  NFT_ID_NAMESPACE,
  NFT_NAME_KEY,
  PREAPPROVAL_CONTEXT_KEY,
  REFERENCE_PACKAGE_MIN_VERSION,
  REFERENCE_PACKAGE_NAME,
  SOULBOUND_TRANSFER_REFUSAL,
  TRANSFER_INSTRUCTION_V2_PACKAGE_ID,
  TRANSFER_INSTRUCTION_V2_PACKAGE_NAME,
  TRANSFER_INSTRUCTION_V2_VERSION,
  isReferenceTemplate,
  templateRef,
  type ChoiceContextData,
  type InstrumentId,
  type NftMode,
  type Party,
  type Transfer,
} from '../daml.ts';
import {
  CredentialsError,
  LedgerApiError,
  LedgerClient,
  createdEvents,
  eventually,
  type AuthProvider,
  type CreatedEvent,
  type DisclosedContract,
  type PackageReference,
  type Transaction,
} from './ledger-client.ts';
import {
  PackageResolutionError,
  packageIdOf,
  packageIds,
  pinProblems,
  resolvePackages,
  type PackageRequirement,
} from './packages.ts';
import { collectionIdProblems } from './public-fetch.ts';
import type { RegistryTransport } from './registry-client.ts';

export const EVIDENCE_FORMAT = 'canton-nft-profile/m1-evidence/v4';
export const EVIDENCE_PLAN_FORMAT = 'canton-nft-profile/m1-evidence-plan/v4';
export const REVIEWER_PACK_FORMAT = 'canton-nft-profile/reviewer-pack/v2';

export const TRANSFER_INSTRUCTION_V2 = `#${TRANSFER_INSTRUCTION_V2_PACKAGE_NAME}:Splice.Api.Token.TransferInstructionV2:TransferInstruction`;
export const TRANSFER_FACTORY_V2 = `#${TRANSFER_INSTRUCTION_V2_PACKAGE_NAME}:Splice.Api.Token.TransferInstructionV2:TransferFactory`;
export const HOLDING_V2 = '#splice-api-token-holding-v2:Splice.Api.Token.HoldingV2:Holding';

export const DEFAULT_COLLECTIONS = { transferable: 'm1-evidence-transferable', soulbound: 'm1-evidence-soulbound' };

const DAY_MS = 86_400_000;
const NO_META = { values: {} };

/** The parties of a run. The operator co-signs the rules and every item; it must be independent of the registry. */
export interface EvidenceParties {
  /** The registry party: `NftRules.admin` and `instrumentId.admin` of every item. */
  admin: Party;
  operator: Party;
  holderA: Party;
  holderB: Party;
}

export interface EvidenceOptions {
  /** Base URL of the participant's Ledger JSON API v2. */
  ledgerApiUrl: string;
  /**
   * Credentials per request. The registry's requests act as the admin, or as the admin and the operator together to
   * create the rules; each holder's requests act as that holder only.
   */
  auth: AuthProvider;
  parties: EvidenceParties;
  /** The registry's off-ledger API: `httpRegistry(url)` for a running server, `inProcessRegistry(registry)` otherwise. */
  registry: RegistryTransport;
  /** The collection ids to use or declare. */
  collections?: { transferable: string; soulbound: string };
  fetch?: typeof fetch;
  /** How long to wait for state another reader sees late (the registry, or a participant). Default 60 s. */
  visibilityTimeoutMs?: number;
  log?: (line: string) => void;
  now?: () => Date;
  /**
   * The synchronizer the run must be pinned to, for example the one a plan reported. The participant is asked for that
   * synchronizer, and the run refuses, before writing, an answer for another one or rules on another one. Default: the
   * rules' synchronizer when they exist, else the one the participant picks.
   */
  synchronizerId?: string;
  /**
   * The packages the run must be pinned to: the `packages` a plan reported, all of them. The run refuses, before
   * writing, a participant that would now run a package with another id for any of them, even at the same version.
   * Default: whichever allowed versions the participant answers.
   */
  packages?: readonly PackageReference[];
}

/** One ledger step: its update id, and the contracts it used or created. */
export interface EvidenceStep {
  name: string;
  description: string;
  /** The parties that submitted it. */
  actAs: Party[];
  /** Absent for a contract the run found and reused. */
  updateId?: string;
  offset?: number;
  contractIds: Record<string, string>;
  /**
   * For a contract the run found and reused: the package that created it. It may differ from the pinned package (an
   * older version, or a newer one if a participant has since lost it); the contract runs as the pinned package.
   */
  reusedPackageId?: string;
}

/** An item holding, with what a verifier needs to disclose it. */
export interface EvidenceItem {
  label: 'transferable' | 'soulbound';
  mode: NftMode;
  instrumentId: InstrumentId;
  owner: Party;
  /**
   * The holding's signatories, as the ledger reported them when the run saw it created: the registry, its operators
   * and, for an item that is not revocable, the account's parties. They confirm an `Nft_PublicFetch` of it, so a
   * verifier asks for package versions they have all vetted, and fails the item if the ledger reports others.
   */
  signatories: Party[];
  contractId: string;
  templateId: string;
  synchronizerId: string;
  createdEventBlob: string;
  /** The update that created this holding. */
  updateId: string;
}

/** A refusal: the HTTP status and the error the API returned. */
export interface Refusal {
  status: number | undefined;
  error: string;
}

/** The created-event blobs of the demo items, for a reviewer who cannot see the private transactions. */
export interface ReviewerPack {
  format: typeof REVIEWER_PACK_FORMAT;
  /** The registry party the items must name and be signed by. */
  admin: Party;
  /** The other parties that must have signed each item: the registry's operators. */
  requiredSignatories: Party[];
  items: EvidenceItem[];
}

export interface EvidenceReport {
  format: typeof EVIDENCE_FORMAT;
  generatedAt: string;
  /**
   * The packages every submission of the run was pinned to: the reference package, then the V2 transfer-instruction
   * interface package the wallets exercise.
   */
  packages: PackageReference[];
  /** The synchronizer every submission of the run was pinned to: the one the packages' vetting was checked on. */
  synchronizerId: string;
  parties: EvidenceParties;
  collections: { transferable: string; soulbound: string };
  steps: EvidenceStep[];
  /** The holdings created by accepting the two mint offers. The transferable one is archived by its transfer. */
  mintedItems: EvidenceItem[];
  /** Holder A's attempt to transfer the soulbound item to holder B. */
  soulboundTransferRefused: { registry: Refusal; ledger: Refusal; holdingStillHeld: string };
  /** The items active at the end of the run: the transferable one held by B, the soulbound one held by A. */
  reviewerPack: ReviewerPack;
}

/** The options of `planEvidence`: those of a run that a read needs. */
export type PlanOptions = Pick<EvidenceOptions, 'ledgerApiUrl' | 'auth' | 'parties' | 'collections' | 'fetch' | 'now'>;

/** What a run would do, read without writing. */
export interface EvidencePlan {
  format: typeof EVIDENCE_PLAN_FORMAT;
  generatedAt: string;
  /**
   * The packages a run would be pinned to, as in `EvidenceReport.packages`; null when the participant has no usable
   * version of one of them.
   */
  packages: PackageReference[] | null;
  /**
   * The synchronizer a run would be pinned to, where those versions are vetted: the rules' one when they exist; null
   * with `packages`.
   */
  synchronizerId: string | null;
  parties: EvidenceParties;
  collections: { transferable: string; soulbound: string };
  /**
   * The rules a run would reuse, with the package that created them and the synchronizer they are assigned to; null
   * when a run would create them.
   */
  rules: { contractId: string; packageId: string; synchronizerId: string } | null;
  /** The collections a run would declare, in order. */
  collectionsToDeclare: string[];
  /** Why a run would stop before writing; empty when it is ready. */
  problems: string[];
  ready: boolean;
}

/** Thrown when the run cannot show a behaviour, for example when the ledger accepts the soulbound transfer. */
export class EvidenceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'EvidenceError';
  }
}

interface RegistryChoiceContext {
  choiceContextData: ChoiceContextData;
  disclosedContracts: DisclosedContract[];
}

interface TransferFactoryReply {
  factoryId: string;
  transferKind: string;
  choiceContext: RegistryChoiceContext;
}

/**
 * The same factory without the receiver's pre-approval, which makes the transfer an offer: the run shows the offer and
 * its acceptance, also when holder B has pre-approved the registry.
 */
function withoutPreapproval(factory: TransferFactoryReply): TransferFactoryReply {
  const { choiceContextData, disclosedContracts } = factory.choiceContext;
  const { [PREAPPROVAL_CONTEXT_KEY]: preapproval, ...values } = choiceContextData.values;
  if (preapproval === undefined) return factory;
  return {
    ...factory,
    transferKind: 'offer',
    choiceContext: {
      choiceContextData: { ...choiceContextData, values },
      disclosedContracts: disclosedContracts.filter((contract) => contract.contractId !== preapproval.value),
    },
  };
}

function account(party: Party) {
  return { owner: party, provider: null, id: '' };
}

/** The text of a refusal: the JSON API's `cause` when it gives one, else its body, else the message. */
export function refusalOf(error: unknown): Refusal {
  if (error instanceof LedgerApiError) {
    let detail = error.body;
    try {
      const parsed = JSON.parse(error.body) as { cause?: unknown };
      if (typeof parsed.cause === 'string' && parsed.cause !== '') detail = parsed.cause;
    } catch {
      // Not JSON: keep the body.
    }
    return { status: error.status, error: (detail === '' ? error.message : detail).slice(0, 4000) };
  }
  return { status: undefined, error: error instanceof Error ? error.message : String(error) };
}

/** The registry's error text of a reply that is not a success. */
function registryErrorOf(body: unknown): string {
  if (typeof body === 'object' && body !== null && typeof (body as { error?: unknown }).error === 'string') {
    return (body as { error: string }).error;
  }
  return typeof body === 'string' ? body.slice(0, 4000) : JSON.stringify(body);
}

/** A generic token-standard wallet: one party, its own Ledger API connection, and the registry's off-ledger API. */
export class Wallet {
  readonly party: Party;
  private readonly ledger: LedgerClient;
  private readonly registry: RegistryTransport;
  private readonly visibilityTimeoutMs: number;

  constructor(party: Party, ledger: LedgerClient, registry: RegistryTransport, visibilityTimeoutMs: number) {
    this.party = party;
    this.ledger = ledger;
    this.registry = registry;
    this.visibilityTimeoutMs = visibilityTimeoutMs;
  }

  private async post<T>(path: string, body: unknown): Promise<T> {
    const reply = await this.registry({ method: 'POST', path, body });
    if (reply.status !== 200) {
      throw new EvidenceError(`registry ${path}: HTTP ${reply.status} ${registryErrorOf(reply.body)}`);
    }
    return reply.body as T;
  }

  /** The one pending transfer instruction of an instrument, through the V2 `TransferInstruction` interface. */
  async instructionOf(instrumentId: string): Promise<string> {
    const found = (await this.ledger.activeContracts(this.party, { interface: TRANSFER_INSTRUCTION_V2 })).filter(
      ({ event }) =>
        (event.interfaceViews ?? []).some(
          (view) => (view.viewValue as { transfer?: Transfer } | undefined)?.transfer?.instrumentId.id === instrumentId
        )
    );
    if (found.length !== 1) {
      throw new EvidenceError(`${this.party}: ${found.length} pending instructions for ${instrumentId}, expected one`);
    }
    return (found[0] as { event: CreatedEvent }).event.contractId;
  }

  /** This wallet's unlocked holding of an instrument, through the V2 `Holding` interface. */
  async holdingOf(instrumentId: string): Promise<{ event: CreatedEvent; synchronizerId: string } | undefined> {
    const found = (await this.ledger.activeContracts(this.party, { interface: HOLDING_V2 })).filter(({ event }) =>
      (event.interfaceViews ?? []).some((view) => {
        const holding = view.viewValue as
          { instrumentId?: InstrumentId; account?: { owner: Party | null }; lock?: unknown } | undefined;
        return (
          holding?.instrumentId?.id === instrumentId && holding.account?.owner === this.party && holding.lock === null
        );
      })
    );
    if (found.length > 1) throw new EvidenceError(`${this.party}: ${found.length} holdings of ${instrumentId}`);
    return found[0];
  }

  /** Accepts a transfer instruction with exactly the choice context and disclosed contracts the registry returned. */
  async accept(instructionCid: string): Promise<Transaction> {
    const path = `/registry/transfer-instruction/v2/${encodeURIComponent(instructionCid)}/choice-contexts/accept`;
    // The registry may read a participant that sees the instruction a moment after this wallet's does.
    const context = await eventually(
      () => this.post<RegistryChoiceContext>(path, { excludeDebugFields: true }),
      this.visibilityTimeoutMs
    );
    return this.ledger.submit({
      actAs: [this.party],
      commands: [
        {
          ExerciseCommand: {
            templateId: TRANSFER_INSTRUCTION_V2,
            contractId: instructionCid,
            choice: 'TransferInstruction_Accept',
            choiceArgument: {
              actors: [this.party],
              extraArgs: { context: context.choiceContextData, meta: NO_META },
            },
          },
        },
      ],
      disclosedContracts: context.disclosedContracts,
    });
  }

  /** A transfer of one held item to another party's account, as a V2 `Transfer`. */
  transferOf(holdingCid: string, instrumentId: InstrumentId, receiver: Party, now: Date) {
    return {
      sender: account(this.party),
      receiver: account(receiver),
      amount: '1.0',
      instrumentId,
      requestedAt: new Date(now.getTime() - 60_000).toISOString(),
      executeBefore: new Date(now.getTime() + DAY_MS).toISOString(),
      inputHoldingCids: [holdingCid],
      meta: NO_META,
    };
  }

  /** Asks the registry's V2 transfer factory for a transfer, with this wallet's party as the only actor. */
  async requestTransferFactory(transfer: unknown): Promise<{ status: number; body: unknown }> {
    return this.registry({
      method: 'POST',
      path: '/registry/transfer-instruction/v2/transfer-factory',
      body: {
        choiceArguments: { transfer, actors: [this.party], extraArgs: { context: { values: {} }, meta: NO_META } },
        excludeDebugFields: true,
      },
    });
  }

  /** Exercises `TransferFactory_Transfer` with a factory and context the registry returned. */
  async transfer(factory: TransferFactoryReply, transfer: unknown): Promise<Transaction> {
    return this.ledger.submit({
      actAs: [this.party],
      commands: [
        {
          ExerciseCommand: {
            templateId: TRANSFER_FACTORY_V2,
            contractId: factory.factoryId,
            choice: 'TransferFactory_Transfer',
            choiceArgument: {
              transfer,
              actors: [this.party],
              extraArgs: { context: factory.choiceContext.choiceContextData, meta: NO_META },
            },
          },
        },
      ],
      disclosedContracts: factory.choiceContext.disclosedContracts,
    });
  }
}

/** The one created event of a reference template in a transaction. */
function createdOf(transaction: Transaction, entity: 'NftRules' | 'NftHolding' | 'NftTransferInstruction') {
  const found = createdEvents(transaction).filter((event) => isReferenceTemplate(event, entity));
  if (found.length !== 1) {
    throw new EvidenceError(`update ${transaction.updateId}: ${found.length} ${entity} created, expected one`);
  }
  return found[0] as CreatedEvent;
}

function itemOf(
  label: EvidenceItem['label'],
  instrumentId: InstrumentId,
  owner: Party,
  event: CreatedEvent,
  synchronizerId: string,
  updateId: string
): EvidenceItem {
  if (event.createdEventBlob === undefined || event.createdEventBlob === '') {
    throw new EvidenceError(`holding ${event.contractId}: the ledger returned no created-event blob`);
  }
  if (event.signatories === undefined || event.signatories.length === 0) {
    throw new EvidenceError(`holding ${event.contractId}: the ledger returned no signatories`);
  }
  return {
    label,
    mode: label === 'transferable' ? 'NftMode_Transferable' : 'NftMode_Soulbound',
    instrumentId,
    owner,
    signatories: event.signatories,
    contractId: event.contractId,
    templateId: event.templateId,
    synchronizerId,
    createdEventBlob: event.createdEventBlob,
    updateId,
  };
}

const sameParties = (a: readonly Party[], b: readonly Party[]) =>
  JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());

/** The registry's rules, as a run finds them, and what it would declare. */
interface RulesInspection {
  rules: CreatedEvent | undefined;
  /** The synchronizer the rules are assigned to; undefined with `rules`. */
  rulesSynchronizerId: string | undefined;
  collectionsToDeclare: string[];
  /** The uniqueness of each collection that is already declared. */
  uniqueness: Map<string, string | null>;
  problems: string[];
}

/**
 * Reads the registry's rules as the admin: the one rules contract of this registry and operator, if any. Also checks
 * the collection ids, declared or not, so that a plan reports and a run refuses, before writing, an id
 * `NftRules_DeclareCollection` would refuse (`collectionIdProblems`) or the same id for both collections.
 */
async function inspectRules(
  ledger: LedgerClient,
  parties: EvidenceParties,
  collections: { transferable: string; soulbound: string }
): Promise<RulesInspection> {
  const { admin, operator } = parties;
  const existing = (await ledger.activeContracts(admin, { template: templateRef('NftRules') })).filter(({ event }) => {
    const payload = event.createArgument as { admin?: Party; operators?: Party[] };
    return (
      isReferenceTemplate(event, 'NftRules') &&
      payload.admin === admin &&
      sameParties(payload.operators ?? [], [operator])
    );
  });
  const problems: string[] = [];
  if (collections.transferable === collections.soulbound) {
    problems.push(`the transferable and soulbound collections must differ (both are ${collections.transferable})`);
  }
  // A Set: the same id twice is a problem above, and must not be declared twice.
  const collectionIds = [...new Set([collections.transferable, collections.soulbound])];
  for (const collectionId of collectionIds) {
    problems.push(
      ...collectionIdProblems(collectionId).map((problem) => `collection ${JSON.stringify(collectionId)}: ${problem}`)
    );
  }
  if (existing.length > 1) {
    problems.push(`${existing.length} rules contracts of this registry and operator; expected at most one`);
  }
  const found = existing.length === 1 ? existing[0] : undefined;
  const rules = found?.event;
  // A Map, not an object: a collection id such as `__proto__` is valid and must not reach the prototype.
  const declared = new Map(
    rules === undefined ? [] : (rules.createArgument as { collections: [string, string | null][] }).collections
  );
  const uniqueness = new Map<string, string | null>();
  const collectionsToDeclare: string[] = [];
  for (const collectionId of collectionIds) {
    if (!declared.has(collectionId)) {
      collectionsToDeclare.push(collectionId);
      continue;
    }
    const value = declared.get(collectionId) ?? null;
    if (value === 'NftUniqueness_Enforced') {
      problems.push(
        `collection ${collectionId} declares enforced uniqueness; the evidence run uses a collection with policy uniqueness or none`
      );
    }
    uniqueness.set(collectionId, value);
  }
  return { rules, rulesSynchronizerId: found?.synchronizerId, collectionsToDeclare, uniqueness, problems };
}

/**
 * The packages a run needs, for its four parties: the reference package, at `REFERENCE_PACKAGE_MIN_VERSION` or newer,
 * and the V2 transfer-instruction interface package at exactly `TRANSFER_INSTRUCTION_V2_VERSION`, which the wallets'
 * `TransferInstruction_Accept` and `TransferFactory_Transfer` name by package name.
 */
export function evidenceRequirements(parties: EvidenceParties): PackageRequirement[] {
  const all = [parties.admin, parties.operator, parties.holderA, parties.holderB];
  return [
    { packageName: REFERENCE_PACKAGE_NAME, minVersion: REFERENCE_PACKAGE_MIN_VERSION, parties: all },
    {
      packageName: TRANSFER_INSTRUCTION_V2_PACKAGE_NAME,
      exactVersion: TRANSFER_INSTRUCTION_V2_VERSION,
      exactPackageId: TRANSFER_INSTRUCTION_V2_PACKAGE_ID,
      reason:
        `${REFERENCE_PACKAGE_NAME} implements the V2 transfer-instruction interfaces of exactly ` +
        `v${TRANSFER_INSTRUCTION_V2_VERSION}, and an interface cannot be upgraded, so TransferInstruction_Accept and ` +
        'TransferFactory_Transfer through another version fail',
      parties: all,
    },
  ];
}

/**
 * The synchronizer to ask the participant about: the one the caller pins the run to, else the rules' when they exist
 * (every exercise of the run acts on them, and a submission pinned to another synchronizer would fail or reassign
 * them), else none, so the participant picks. Rules on another synchronizer than the pinned one are a problem.
 */
function synchronizerToAsk(
  pinned: string | undefined,
  inspection: RulesInspection
): { synchronizerId: string | undefined; problems: string[] } {
  const rulesOn = inspection.rulesSynchronizerId;
  if (pinned !== undefined && rulesOn !== undefined && rulesOn !== pinned) {
    return {
      synchronizerId: pinned,
      problems: [
        `the rules ${inspection.rules?.contractId} are on synchronizer ${rulesOn}, not ${pinned}, the one the run is ` +
          'pinned to',
      ],
    };
  }
  return { synchronizerId: pinned ?? rulesOn, problems: [] };
}

/**
 * What a run with these options would do, read without writing: the packages and the synchronizer it would be pinned
 * to, the rules it would reuse or create, the collections it would declare, and anything that would stop it before its
 * first write.
 */
export async function planEvidence(options: PlanOptions): Promise<EvidencePlan> {
  const collections = options.collections ?? DEFAULT_COLLECTIONS;
  const now = options.now ?? (() => new Date());
  const ledger = new LedgerClient({
    url: options.ledgerApiUrl,
    auth: options.auth,
    ...(options.fetch !== undefined && { fetch: options.fetch }),
  });
  const inspection = await inspectRules(ledger, options.parties, collections);
  const problems: string[] = [];
  let packages: PackageReference[] | null = null;
  let synchronizerId: string | null = null;
  try {
    const resolved = await resolvePackages(
      ledger,
      options.parties.admin,
      evidenceRequirements(options.parties),
      inspection.rulesSynchronizerId
    );
    packages = resolved.references;
    synchronizerId = resolved.synchronizerId;
  } catch (error) {
    if (!(error instanceof PackageResolutionError)) throw error;
    problems.push(...error.problems);
  }
  problems.push(...inspection.problems);
  return {
    format: EVIDENCE_PLAN_FORMAT,
    generatedAt: now().toISOString(),
    packages,
    synchronizerId,
    parties: options.parties,
    collections,
    rules:
      inspection.rules === undefined || inspection.rulesSynchronizerId === undefined
        ? null
        : {
            contractId: inspection.rules.contractId,
            packageId: packageIdOf(inspection.rules.templateId),
            synchronizerId: inspection.rulesSynchronizerId,
          },
    collectionsToDeclare: inspection.collectionsToDeclare,
    problems,
    ready: problems.length === 0,
  };
}

/** Runs the Milestone 1 evidence flow and returns its report. Throws `EvidenceError` when a behaviour is not shown. */
export async function runEvidence(options: EvidenceOptions): Promise<EvidenceReport> {
  const { admin, operator, holderA, holderB } = options.parties;
  const collections = options.collections ?? DEFAULT_COLLECTIONS;
  const now = options.now ?? (() => new Date());
  const log = options.log ?? (() => {});
  const visibility = options.visibilityTimeoutMs ?? 60_000;
  const connection = {
    url: options.ledgerApiUrl,
    auth: options.auth,
    ...(options.fetch !== undefined && { fetch: options.fetch }),
  };
  // 0. The rules and the packages, before anything is written; then every submission is pinned to the packages, on the
  // synchronizer where the participant found them vetted: the rules' one, or the one the caller pinned.
  const reader = new LedgerClient(connection);
  const inspection = await inspectRules(reader, options.parties, collections);
  const asked = synchronizerToAsk(options.synchronizerId, inspection);
  const refusals = [...inspection.problems, ...asked.problems];
  if (refusals.length > 0) throw new EvidenceError(refusals.join('; '));
  const resolved = await resolvePackages(reader, admin, evidenceRequirements(options.parties), asked.synchronizerId);
  const packages = resolved.references;
  const [reference] = packages;
  if (reference === undefined) throw new EvidenceError('the participant named no reference package');
  if (options.packages !== undefined) {
    const problems = pinProblems(packages, options.packages);
    if (problems.length > 0) throw new PackageResolutionError(problems);
  }
  const { synchronizerId } = resolved;
  for (const { packageName, packageVersion, packageId } of packages) {
    log(`${packageName} v${packageVersion} (${packageId}) on ${synchronizerId}`);
  }
  // The wallets share this client, so their interface choices run the interface package found here too.
  const ledger = new LedgerClient({
    ...connection,
    packageIdSelectionPreference: packageIds(packages),
    synchronizerId,
  });
  const steps: EvidenceStep[] = [];
  const record = (step: EvidenceStep) => {
    steps.push(step);
    log(`${step.name}: ${step.updateId === undefined ? 'reused' : `update ${step.updateId}`}`);
  };
  const stepOf = (
    name: string,
    description: string,
    actAs: Party[],
    transaction: Transaction,
    contractIds: Record<string, string>
  ): EvidenceStep => ({
    name,
    description,
    actAs,
    updateId: transaction.updateId,
    offset: transaction.offset,
    contractIds,
  });

  // 1. The rules and the two collections.
  let rules: CreatedEvent;
  if (inspection.rules !== undefined) {
    rules = inspection.rules;
    const reusedPackageId = packageIdOf(rules.templateId);
    record({
      name: 'rules',
      description:
        reusedPackageId === reference.packageId
          ? 'The registry rules (NftRules), found and reused.'
          : 'The registry rules (NftRules), found and reused; created under another package, they run as the pinned one.',
      actAs: [],
      contractIds: { rules: rules.contractId },
      reusedPackageId,
    });
  } else {
    const created = await ledger.submit({
      actAs: [admin, operator],
      commands: [
        {
          CreateCommand: {
            templateId: templateRef('NftRules'),
            createArguments: { admin, operators: [operator], burnsAccepted: false, collections: [] },
          },
        },
      ],
    });
    rules = createdOf(created, 'NftRules');
    record(
      stepOf('create-rules', 'The registry and its operator create the rules (NftRules).', [admin, operator], created, {
        rules: rules.contractId,
      })
    );
  }

  const uniqueness = inspection.uniqueness;
  for (const collectionId of inspection.collectionsToDeclare) {
    const declaredTx = await ledger.submit({
      actAs: [admin],
      commands: [
        {
          ExerciseCommand: {
            templateId: templateRef('NftRules'),
            contractId: rules.contractId,
            choice: 'NftRules_DeclareCollection',
            choiceArgument: { collectionId, uniqueness: 'NftUniqueness_Policy' },
          },
        },
      ],
    });
    const previous = rules.contractId;
    rules = createdOf(declaredTx, 'NftRules');
    uniqueness.set(collectionId, 'NftUniqueness_Policy');
    record(
      stepOf(
        `declare-collection:${collectionId}`,
        `The registry declares the collection ${collectionId} (NftRules_DeclareCollection).`,
        [admin],
        declaredTx,
        { previousRules: previous, rules: rules.contractId }
      )
    );
  }

  // 2. The registry offers holder A one item of each mode.
  const offer = async (label: EvidenceItem['label']) => {
    const collectionId = label === 'transferable' ? collections.transferable : collections.soulbound;
    const mode: NftMode = label === 'transferable' ? 'NftMode_Transferable' : 'NftMode_Soulbound';
    const instrumentId = { admin, id: `${NFT_ID_NAMESPACE}${collectionId}/${crypto.randomUUID()}` };
    const time = now();
    const transaction = await ledger.submit({
      actAs: [admin],
      commands: [
        {
          ExerciseCommand: {
            templateId: templateRef('NftRules'),
            contractId: rules.contractId,
            choice: 'NftRules_OfferMint',
            choiceArgument: {
              receiver: account(holderA),
              item: {
                instrumentId,
                meta: { values: { [NFT_NAME_KEY]: `Milestone 1 evidence: ${label} item` } },
                nft: {
                  mode,
                  uniqueness: uniqueness.get(collectionId) ?? null,
                  revocable: label === 'soulbound' ? true : null,
                  supersedes: null,
                },
              },
              collectionCid: null,
              requestedAt: new Date(time.getTime() - 60_000).toISOString(),
              executeBefore: new Date(time.getTime() + DAY_MS).toISOString(),
              reason: 'Milestone 1 evidence',
              preapprovalCid: null,
            },
          },
        },
      ],
    });
    const instruction = createdOf(transaction, 'NftTransferInstruction');
    record(
      stepOf(
        `offer-mint:${label}`,
        `The registry offers holder A a ${label} item (NftRules_OfferMint).`,
        [admin],
        transaction,
        { rules: rules.contractId, instruction: instruction.contractId }
      )
    );
    return instrumentId;
  };
  const transferableId = await offer('transferable');
  const soulboundId = await offer('soulbound');

  // 3. Holder A accepts both offers, as a generic wallet.
  const walletA = new Wallet(holderA, ledger, options.registry, visibility);
  const walletB = new Wallet(holderB, ledger, options.registry, visibility);
  const acceptMint = async (label: EvidenceItem['label'], instrumentId: InstrumentId): Promise<EvidenceItem> => {
    const instructionCid = await eventually(() => walletA.instructionOf(instrumentId.id), visibility);
    const transaction = await walletA.accept(instructionCid);
    const holding = createdOf(transaction, 'NftHolding');
    record(
      stepOf(
        `accept-mint:${label}`,
        `Holder A accepts the ${label} mint offer (TransferInstruction_Accept, V2).`,
        [holderA],
        transaction,
        { instruction: instructionCid, holding: holding.contractId }
      )
    );
    return itemOf(label, instrumentId, holderA, holding, transaction.synchronizerId, transaction.updateId);
  };
  const mintedTransferable = await acceptMint('transferable', transferableId);
  const mintedSoulbound = await acceptMint('soulbound', soulboundId);

  // 4. Holder A transfers the transferable item to holder B, who accepts.
  const transfer = walletA.transferOf(mintedTransferable.contractId, transferableId, holderB, now());
  const factoryAnswer = await eventually(async () => {
    const reply = await walletA.requestTransferFactory(transfer);
    if (reply.status !== 200) {
      throw new EvidenceError(`registry transfer factory: HTTP ${reply.status} ${registryErrorOf(reply.body)}`);
    }
    return reply.body as TransferFactoryReply;
  }, visibility);
  const factoryReply = withoutPreapproval(factoryAnswer);
  if (factoryReply.transferKind !== 'offer') {
    throw new EvidenceError(`registry transfer factory: transferKind ${factoryReply.transferKind}, expected offer`);
  }
  const offered = await walletA.transfer(factoryReply, transfer);
  const transferInstruction = createdOf(offered, 'NftTransferInstruction');
  record(
    stepOf(
      'transfer-offer:transferable',
      'Holder A offers the transferable item to holder B through the transfer factory (TransferFactory_Transfer, V2).',
      [holderA],
      offered,
      {
        factory: factoryReply.factoryId,
        inputHolding: mintedTransferable.contractId,
        instruction: transferInstruction.contractId,
      }
    )
  );
  const receivedCid = await eventually(() => walletB.instructionOf(transferableId.id), visibility);
  const received = await walletB.accept(receivedCid);
  const heldByB = createdOf(received, 'NftHolding');
  record(
    stepOf(
      'accept-transfer:transferable',
      'Holder B accepts the transfer (TransferInstruction_Accept, V2).',
      [holderB],
      received,
      { instruction: receivedCid, holding: heldByB.contractId }
    )
  );
  const finalTransferable = itemOf(
    'transferable',
    transferableId,
    holderB,
    heldByB,
    received.synchronizerId,
    received.updateId
  );

  // 5. Holder A tries to transfer the soulbound item: the registry and the ledger both refuse.
  const soulboundTransfer = walletA.transferOf(mintedSoulbound.contractId, soulboundId, holderB, now());
  // A registry that does not see the item yet refuses it as not active, so wait for the expected refusal as the
  // transferable item's factory waits for a success; any other reply fails the run once the wait is over.
  const registryRefusal: Refusal = await eventually(async () => {
    const reply = await walletA.requestTransferFactory(soulboundTransfer);
    const error = registryErrorOf(reply.body);
    if (reply.status !== 400 || error !== SOULBOUND_TRANSFER_REFUSAL) {
      throw new EvidenceError(
        `registry transfer factory for the soulbound item: HTTP ${reply.status} ${error}; ` +
          `expected HTTP 400 ${SOULBOUND_TRANSFER_REFUSAL}`
      );
    }
    return { status: reply.status, error };
  }, visibility);
  // The registry refuses to build the transfer, so the wallet submits it with the factory and context the registry
  // gave for the transferable item: the same rules contract. The ledger must refuse it on its own.
  let ledgerRefusal: Refusal;
  let refusedForMode = false;
  try {
    const accepted = await walletA.transfer(factoryReply, soulboundTransfer);
    throw new EvidenceError(`the ledger accepted a transfer of the soulbound item (update ${accepted.updateId})`);
  } catch (error) {
    if (error instanceof EvidenceError || error instanceof CredentialsError) throw error;
    ledgerRefusal = refusalOf(error);
    // The JSON API embeds the Daml assertion's message in the failure's cause, whatever it wraps it in. Match the
    // whole response, before the report shortens it.
    refusedForMode = error instanceof LedgerApiError && error.body.includes(SOULBOUND_TRANSFER_REFUSAL);
  }
  if (!refusedForMode) {
    throw new EvidenceError(`the ledger refused the soulbound transfer for another reason: ${ledgerRefusal.error}`);
  }
  const stillHeld = await walletA.holdingOf(soulboundId.id);
  if (stillHeld?.event.contractId !== mintedSoulbound.contractId) {
    throw new EvidenceError('after the refused transfer, holder A no longer holds the soulbound item unchanged');
  }
  log(`soulbound transfer refused: registry HTTP ${registryRefusal.status}, ledger HTTP ${ledgerRefusal.status}`);

  return {
    format: EVIDENCE_FORMAT,
    generatedAt: now().toISOString(),
    packages,
    synchronizerId,
    parties: options.parties,
    collections,
    steps,
    mintedItems: [mintedTransferable, mintedSoulbound],
    soulboundTransferRefused: {
      registry: registryRefusal,
      ledger: ledgerRefusal,
      holdingStillHeld: mintedSoulbound.contractId,
    },
    reviewerPack: {
      format: REVIEWER_PACK_FORMAT,
      admin,
      requiredSignatories: [operator],
      items: [finalTransferable, mintedSoulbound],
    },
  };
}
