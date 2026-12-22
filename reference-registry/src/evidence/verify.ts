// SPDX-License-Identifier: Apache-2.0

/**
 * The reviewer-pack verifier (profile CIP, section 9). A reviewer cannot see the private transactions of the evidence
 * run, so the run publishes the created-event blobs of its items. For each item, the verifier party exercises
 * `Nft_PublicFetch` with the blob as a disclosed contract. The ledger computes the result from the contract (the
 * holding and `Nft` views, and the signatories), and the item passes when `publicFetchProblems` finds nothing: the
 * expected registry signed it, every required operator signed it, and it is a conforming item.
 *
 * The verifier needs no stake in the items and no rights beyond acting as itself. Its participant must have
 * `NftProfileReference-v01` at `REFERENCE_PACKAGE_MIN_VERSION` or newer, the `Nft` interface package at exactly
 * `NFT_INTERFACE_VERSION` (the one the reference package implements) and the packages they depend on vetted, and be
 * connected to the items' synchronizer. A pack whose items span several synchronizers is refused before anything is
 * submitted. Before the first `Nft_PublicFetch` the verifier asks its participant which versions of the reference
 * package and of the interface package it would run on the items' synchronizer for the verifier and every signatory the
 * pack claims (`verifierRequirements`), refuses versions this code does not work with and an answer for another
 * synchronizer, and pins every submission to the ids it found and to that synchronizer; the report names them. The
 * pinned package computes the views of every item, whichever accepted package created it. Then it checks every item's
 * claims offline (`itemClaimProblems`: the template, the label's mode, the owner and the signatories): unless every
 * item passes, nothing is submitted. Only an active contract can be disclosed, so a blob of an item that has moved on
 * or been archived fails.
 *
 * This module uses only `fetch` and `crypto.randomUUID`.
 */

import {
  NFT_INTERFACE_PACKAGE_ID,
  NFT_INTERFACE_PACKAGE_NAME,
  NFT_INTERFACE_VERSION,
  REFERENCE_PACKAGE_MIN_VERSION,
  REFERENCE_PACKAGE_NAME,
  type NftMode,
  type Party,
} from '../daml.ts';
import {
  CredentialsError,
  LedgerClient,
  type AuthProvider,
  type PackageReference,
  type Transaction,
} from './ledger-client.ts';
import { packageIdOf, packageIds, resolvePackages, type PackageRequirement } from './packages.ts';
import { publicFetchProblems, type PublicFetchResult } from './public-fetch.ts';
import { REVIEWER_PACK_FORMAT, refusalOf, type EvidenceItem, type ReviewerPack } from './runner.ts';

export const NFT_INTERFACE = `#${NFT_INTERFACE_PACKAGE_NAME}:Splice.Api.Token.NonFungible.V1:Nft`;

export const VERIFICATION_REPORT_FORMAT = 'canton-nft-profile/verification-report/v2';

const HOLDING_MODULE = 'Nft.Profile.Reference';

export interface VerifyOptions {
  /** Base URL of the verifier's participant's Ledger JSON API v2. */
  ledgerApiUrl: string;
  auth: AuthProvider;
  /** The party that exercises `Nft_PublicFetch`. It needs no stake in the items. */
  verifier: Party;
  /** The registry the items must belong to. Default: the pack's `admin`. A careful reviewer sets it independently. */
  expectedAdmin?: Party;
  /** The other parties that must have signed each item. Default: the pack's `requiredSignatories`. */
  requiredSignatories?: Party[];
  /**
   * The packages an item's template may come from. Default: the reference package the verification is pinned to, so an
   * item created by any other package (another version, or a template that only implements the same interfaces) fails.
   * Set it to accept items created by other released versions; the pinned package still computes their views.
   */
  acceptedPackageIds?: string[];
  fetch?: typeof fetch;
}

/**
 * What became of an item's `Nft_PublicFetch` submission: `not submitted` (the verifier refused the item first, or had
 * no credentials to submit with), `committed`, `refused` (the participant answered with a 4xx other than 408: the
 * command was rejected, nothing was committed) or `unknown` (no answer, a timeout or a 5xx: the participant may have
 * committed it before the answer was lost, so the item is failed without claiming the ledger refused it).
 */
export type SubmissionOutcome = 'not submitted' | 'committed' | 'refused' | 'unknown';

/** Whether a failed submission's HTTP status (undefined when no answer came) is a rejection or leaves it unknown. */
export function submissionOutcomeOf(status: number | undefined): 'refused' | 'unknown' {
  return status !== undefined && status >= 400 && status < 500 && status !== 408 ? 'refused' : 'unknown';
}

export interface ItemVerification {
  label: string;
  contractId: string;
  /** The package of the item's template, from the pack: the package that created the item. */
  templatePackageId: string;
  instrumentId: string;
  passed: boolean;
  /** `publicFetchProblems`, or why the `Nft_PublicFetch` submission did not give a result. */
  problems: string[];
  submission: SubmissionOutcome;
  /** The update of the `Nft_PublicFetch` submission. */
  updateId?: string;
  result?: PublicFetchResult;
}

export interface VerificationReport {
  format: typeof VERIFICATION_REPORT_FORMAT;
  verifier: Party;
  /** The packages every `Nft_PublicFetch` was pinned to: the reference package, then the `Nft` interface package. */
  packages: PackageReference[];
  /** The synchronizer of every item, which every `Nft_PublicFetch` was pinned to and the packages were checked on. */
  synchronizerId: string;
  /** The packages an item's `NftHolding` template was accepted from. */
  acceptedPackageIds: string[];
  expectedAdmin: Party;
  requiredSignatories: Party[];
  passed: boolean;
  items: ItemVerification[];
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;
const isString = (value: unknown): value is string => typeof value === 'string' && value !== '';
const isPartyList = (value: unknown): value is Party[] =>
  Array.isArray(value) && value.length > 0 && value.every(isString);

/** The mode each label of a pack names: the verdict line prints the label, so it must agree with the mode checked. */
// A Map, not an object: a label such as `toString` must not reach the prototype.
const MODE_OF_LABEL = new Map<string, NftMode>([
  ['transferable', 'NftMode_Transferable'],
  ['soulbound', 'NftMode_Soulbound'],
]);

/**
 * The reviewer pack of an evidence report, or a pack on its own, checked for shape. Every item names its label
 * (`transferable` or `soulbound`), the mode that label stands for, its owner and its signatories, which the
 * verification checks against the ledger. Throws with the first field that is missing or wrong.
 */
export function parseReviewerPack(json: unknown): ReviewerPack {
  const pack = isRecord(json) && isRecord(json.reviewerPack) ? json.reviewerPack : json;
  if (!isRecord(pack) || pack.format !== REVIEWER_PACK_FORMAT) {
    throw new Error(`not a reviewer pack: expected format ${REVIEWER_PACK_FORMAT}`);
  }
  if (!isString(pack.admin)) throw new Error('reviewer pack: admin is missing');
  if (!Array.isArray(pack.requiredSignatories) || !pack.requiredSignatories.every(isString)) {
    throw new Error('reviewer pack: requiredSignatories must be a list of parties');
  }
  if (!Array.isArray(pack.items) || pack.items.length === 0) throw new Error('reviewer pack: items is empty');
  pack.items.forEach((item: unknown, index) => {
    if (!isRecord(item)) throw new Error(`reviewer pack: item ${index} is not an object`);
    for (const field of ['label', 'contractId', 'templateId', 'synchronizerId', 'createdEventBlob'] as const) {
      if (!isString(item[field])) throw new Error(`reviewer pack: item ${index} has no ${field}`);
    }
    if (!isRecord(item.instrumentId) || !isString(item.instrumentId.id)) {
      throw new Error(`reviewer pack: item ${index} has no instrumentId.id`);
    }
    if (!isString(item.owner)) throw new Error(`reviewer pack: item ${index} has no owner`);
    if (!isPartyList(item.signatories)) {
      throw new Error(`reviewer pack: item ${index} has no signatories (a non-empty list of parties)`);
    }
    const mode = MODE_OF_LABEL.get(item.label as string);
    if (mode === undefined) {
      throw new Error(`reviewer pack: item ${index} has label ${String(item.label)}, not transferable or soulbound`);
    }
    if (item.mode !== mode) {
      throw new Error(`reviewer pack: item ${index} is labelled ${String(item.label)}, so its mode must be ${mode}`);
    }
  });
  return pack as unknown as ReviewerPack;
}

/**
 * The packages a verification runs, for every party that takes part in an `Nft_PublicFetch`: the verifier submits it,
 * and the holding's signatories (the registry, all its operators and, for an item that is not revocable, the account's
 * parties) are its informees and confirm it. A revocable item's owner is only an observer and takes no part. Their
 * participants must all have vetted the version the verifier pins to. The confirmers are exactly the signatories each
 * item of the pack claims; `expectedAdmin` and `requiredSignatories` are policy (who must have signed), not who will
 * confirm, so they are not used here. A pack that understates the signatories can only get a refused submission, an
 * item failure, never a false pass: the verification fails an item whose signatories the ledger reports otherwise. Only
 * non-empty strings are asked for: an item that claims none fails before submission.
 */
export function verifierRequirements(verifier: Party, pack: ReviewerPack): PackageRequirement[] {
  const claimed = pack.items.flatMap((item) => (Array.isArray(item.signatories) ? item.signatories : []));
  const parties = [...new Set([verifier, ...claimed.filter(isString)])];
  return [
    { packageName: REFERENCE_PACKAGE_NAME, minVersion: REFERENCE_PACKAGE_MIN_VERSION, parties },
    {
      packageName: NFT_INTERFACE_PACKAGE_NAME,
      exactVersion: NFT_INTERFACE_VERSION,
      exactPackageId: NFT_INTERFACE_PACKAGE_ID,
      reason:
        `${REFERENCE_PACKAGE_NAME} implements the Nft interface of exactly v${NFT_INTERFACE_VERSION}, ` +
        'and an interface cannot be upgraded, so Nft_PublicFetch through another version fails',
      parties,
    },
  ];
}

/**
 * The one synchronizer of a pack's items, which every submission is pinned to. Throws when an item names none, and when
 * the items span several: a verification runs on one.
 */
export function packSynchronizer(pack: ReviewerPack): string {
  if (pack.items.length === 0) throw new Error('reviewer pack: items is empty');
  pack.items.forEach((item, index) => {
    if (!isString(item.synchronizerId)) throw new Error(`reviewer pack: item ${index} has no synchronizerId`);
  });
  const synchronizers = [...new Set(pack.items.map((item) => item.synchronizerId))];
  if (synchronizers.length !== 1) {
    throw new Error(
      `reviewer pack: the items span ${synchronizers.length} synchronizers (${synchronizers.join(', ')}); ` +
        'a verification runs on one, so verify the items of each synchronizer as a pack of their own'
    );
  }
  return synchronizers[0] as string;
}

/**
 * The problems of an item's claims that need no ledger, checked for every item before anything is submitted: its
 * template is the reference `NftHolding` of an accepted package (the views are only as good as the template that
 * computes them, and the participant checks the blob against this template id when the item is disclosed), its label
 * stands for the mode it names (the verdict line prints the label), and it names its contract, blob, instrument, owner
 * and signatories. The types require all of these, but a caller that does not use `parseReviewerPack` can pass
 * anything.
 */
export function itemClaimProblems(item: EvidenceItem, acceptedPackageIds: readonly string[]): string[] {
  const problems: string[] = [];
  const holdingTemplate = `${HOLDING_MODULE}:NftHolding`;
  const templateId = String(item.templateId);
  if (!templateId.endsWith(`:${holdingTemplate}`) || !acceptedPackageIds.includes(packageIdOf(templateId))) {
    problems.push(
      `template: ${templateId} is not ${holdingTemplate} of an accepted package (${acceptedPackageIds.join(', ')})`
    );
  }
  const mode = MODE_OF_LABEL.get(String(item.label));
  if (mode === undefined || item.mode !== mode) {
    problems.push(
      `label: ${String(item.label)} stands for ${mode ?? 'no mode'}, the pack names ${item.mode ?? '(none)'}`
    );
  }
  for (const field of ['contractId', 'createdEventBlob', 'owner'] as const) {
    if (!isString(item[field])) problems.push(`${field}: the pack names none`);
  }
  if (!isString(item.instrumentId?.id)) problems.push('instrumentId.id: the pack names none');
  if (!isPartyList(item.signatories)) problems.push('signatories: the pack names none');
  return problems;
}

/**
 * Exercises `Nft_PublicFetch` on each item of the pack as the verifier, on the items' synchronizer, and checks each
 * result. Throws, before submitting anything, for a pack whose items name no synchronizer or several, and with
 * `PackageResolutionError` when the participant would not run the packages this code needs there. Submits nothing
 * unless every item passes `itemClaimProblems`: otherwise the items that fail it carry their problems, every other item
 * fails as not verified, and a pack that cannot pass costs no submission. Once it submits, it does not throw: a failed
 * submission or a result it cannot read fails that item, so the report keeps what every submission did.
 */
export async function verifyReviewerPack(pack: ReviewerPack, options: VerifyOptions): Promise<VerificationReport> {
  const synchronizerId = packSynchronizer(pack);
  const expectedAdmin = options.expectedAdmin ?? pack.admin;
  const requiredSignatories = options.requiredSignatories ?? pack.requiredSignatories;
  const connection = {
    url: options.ledgerApiUrl,
    auth: options.auth,
    ...(options.fetch !== undefined && { fetch: options.fetch }),
  };
  const { references: packages } = await resolvePackages(
    new LedgerClient(connection),
    options.verifier,
    verifierRequirements(options.verifier, pack),
    synchronizerId
  );
  const ledger = new LedgerClient({
    ...connection,
    packageIdSelectionPreference: packageIds(packages),
    synchronizerId,
  });
  const acceptedPackageIds = options.acceptedPackageIds ?? [(packages[0] as PackageReference).packageId];
  const claimProblems = pack.items.map((item) => itemClaimProblems(item, acceptedPackageIds));
  const refused = claimProblems.flatMap((problems, index) => (problems.length > 0 ? [index] : []));
  const items: ItemVerification[] = [];
  if (refused.length > 0) {
    const notVerified =
      `not verified: ${refused.length === 1 ? 'item' : 'items'} ${refused.join(', ')} of the pack ` +
      `${refused.length === 1 ? 'was' : 'were'} refused before submission`;
    pack.items.forEach((item, index) => {
      const problems = claimProblems[index] as string[];
      items.push({
        ...baseOf(item),
        passed: false,
        submission: 'not submitted',
        problems: problems.length > 0 ? problems : [notVerified],
      });
    });
  } else {
    for (const item of pack.items) {
      items.push(await verifyItem(ledger, options.verifier, expectedAdmin, requiredSignatories, item));
    }
  }
  return {
    format: VERIFICATION_REPORT_FORMAT,
    verifier: options.verifier,
    packages,
    synchronizerId,
    acceptedPackageIds,
    expectedAdmin,
    requiredSignatories,
    passed: items.every((item) => item.passed),
    items,
  };
}

function baseOf(item: EvidenceItem) {
  return {
    label: item.label,
    contractId: item.contractId,
    templatePackageId: packageIdOf(String(item.templateId)),
    instrumentId: item.instrumentId?.id ?? '(none)',
  };
}

const showParties = (parties: readonly Party[]) => [...parties].sort().join(', ') || '(none)';

/**
 * Submits an item's `Nft_PublicFetch`, once every item has passed `itemClaimProblems`, and checks the result. Never
 * throws: whatever the ledger answers, the item records what became of the submission.
 */
async function verifyItem(
  ledger: LedgerClient,
  verifier: Party,
  expectedAdmin: Party,
  requiredSignatories: Party[],
  item: EvidenceItem
): Promise<ItemVerification> {
  const base = baseOf(item);
  let transaction;
  try {
    transaction = await ledger.submit({
      actAs: [verifier],
      shape: 'LEDGER_EFFECTS',
      commands: [
        {
          ExerciseCommand: {
            templateId: NFT_INTERFACE,
            contractId: item.contractId,
            choice: 'Nft_PublicFetch',
            choiceArgument: { actors: [verifier] },
          },
        },
      ],
      disclosedContracts: [
        {
          templateId: item.templateId,
          contractId: item.contractId,
          createdEventBlob: item.createdEventBlob,
          synchronizerId: item.synchronizerId,
        },
      ],
    });
  } catch (error) {
    if (error instanceof CredentialsError) {
      const problems = [`Nft_PublicFetch not submitted: ${error.message}`];
      return { ...base, passed: false, submission: 'not submitted', problems };
    }
    const refusal = refusalOf(error);
    const submission = submissionOutcomeOf(refusal.status);
    const answer = refusal.status === undefined ? 'no answer' : `HTTP ${refusal.status}`;
    const problem =
      submission === 'refused'
        ? `Nft_PublicFetch refused (${answer}): ${refusal.error}`
        : `Nft_PublicFetch outcome unknown (${answer}), the participant may have committed it: ${refusal.error}`;
    return { ...base, passed: false, submission, problems: [problem] };
  }
  // The submission is committed from here on, so an answer that cannot be read fails the item and keeps its update id.
  const committed = { ...base, submission: 'committed' as const, updateId: transaction.updateId };
  try {
    const result = publicFetchResultOf(transaction, item.contractId);
    const problems = resultProblems(result, expectedAdmin, requiredSignatories, item);
    return { ...committed, passed: problems.length === 0, problems, result };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return {
      ...committed,
      passed: false,
      problems: [`Nft_PublicFetch was committed, but its result could not be checked: ${reason}`],
    };
  }
}

/** The result of the item's `Nft_PublicFetch` in the committed transaction. Throws when there is none to check. */
function publicFetchResultOf(transaction: Transaction, contractId: string): PublicFetchResult {
  const exercised = transaction.events.find(
    (event) => event.ExercisedEvent?.choice === 'Nft_PublicFetch' && event.ExercisedEvent.contractId === contractId
  )?.ExercisedEvent;
  const result = exercised?.exerciseResult;
  if (!isRecord(result)) throw new Error('the transaction reports no Nft_PublicFetch result');
  if (!isPartyList(result.signatories)) throw new Error('the result names no signatories');
  return result as unknown as PublicFetchResult;
}

/** `publicFetchProblems`, and where the pack's claims about the item differ from what the ledger reports. */
function resultProblems(
  result: PublicFetchResult,
  expectedAdmin: Party,
  requiredSignatories: readonly Party[],
  item: EvidenceItem
): string[] {
  const problems = publicFetchProblems(expectedAdmin, requiredSignatories, result);
  if (result.holdingView.instrumentId.id !== item.instrumentId.id) {
    problems.push(`instrumentId.id: the ledger reports ${result.holdingView.instrumentId.id}, the pack names another`);
  }
  // The pack's claims about the item must match what the ledger reports: a soulbound item must be soulbound, and the
  // signatories the verifier asked package versions for must be the ones that confirmed.
  if (result.nftView.mode !== item.mode) {
    problems.push(`mode: the ledger reports ${result.nftView.mode}, the pack names ${item.mode}`);
  }
  if (result.holdingView.account.owner !== item.owner) {
    problems.push(
      `account.owner: the ledger reports ${result.holdingView.account.owner ?? '(none)'}, the pack names another`
    );
  }
  if (showParties([...new Set(result.signatories)]) !== showParties([...new Set(item.signatories)])) {
    problems.push(
      `signatories: the ledger reports ${showParties(result.signatories)}, the pack names ${showParties(item.signatories)}`
    );
  }
  return problems;
}

/** A plain-text report: one line per item, its problems below it, and the verdict. */
export function formatVerificationReport(report: VerificationReport): string {
  const lines = [
    `Verifier: ${report.verifier}`,
    ...report.packages.map(
      (reference) => `Package: ${reference.packageName} v${reference.packageVersion} (${reference.packageId})`
    ),
    `Synchronizer: ${report.synchronizerId}`,
    `Expected registry: ${report.expectedAdmin}`,
    `Required signatories: ${report.requiredSignatories.join(', ') || '(none besides the registry)'}`,
    `Accepted item packages: ${report.acceptedPackageIds.join(', ')}`,
    '',
  ];
  for (const item of report.items) {
    lines.push(`${item.passed ? 'PASS' : 'FAIL'}  ${item.label}  ${item.instrumentId}`);
    lines.push(`      contract ${item.contractId}${item.updateId === undefined ? '' : `, update ${item.updateId}`}`);
    lines.push(`      created under package ${item.templatePackageId}`);
    if (item.result !== undefined) {
      lines.push(
        `      owner ${item.result.holdingView.account.owner ?? '(none)'}, mode ${item.result.nftView.mode}, signed by ${item.result.signatories.join(', ')}`
      );
    }
    for (const problem of item.problems) lines.push(`      - ${problem}`);
  }
  lines.push('', report.passed ? 'All items verified.' : 'Verification failed.');
  return `${lines.join('\n')}\n`;
}
