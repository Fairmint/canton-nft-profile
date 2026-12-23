// SPDX-License-Identifier: Apache-2.0

// A small simulation of the Ledger JSON API v2 for the evidence runner's unit tests: just enough of the reference
// package's behaviour (rules, collections, mint offers, transfers, Nft_PublicFetch) to run the flow, with synthetic
// parties and contract ids. It is not the ledger: the LocalNet integration test runs the real one.

import {
  NFT_INTERFACE_PACKAGE_ID,
  NFT_INTERFACE_PACKAGE_NAME,
  REFERENCE_PACKAGE_NAME,
  PREAPPROVAL_CONTEXT_KEY,
  RULES_CONTEXT_KEY,
  SOULBOUND_TRANSFER_REFUSAL,
  TRANSFER_INSTRUCTION_V2_PACKAGE_ID,
  TRANSFER_INSTRUCTION_V2_PACKAGE_NAME,
  TRANSFER_INSTRUCTION_V2_VERSION,
  accountParties,
  type Account,
  type NftHolding,
  type NftItem,
  type NftPreapproval,
  type NftRules,
  type NftTransferInstruction,
  type ReferenceTemplate,
  type Transfer,
} from '../src/daml.ts';
import { HOLDING_V2, TRANSFER_FACTORY_V2, TRANSFER_INSTRUCTION_V2 } from '../src/evidence/runner.ts';
import { NFT_INTERFACE } from '../src/evidence/verify.ts';
import type { PackageReference } from '../src/evidence/ledger-client.ts';
import type { ActiveContract, LedgerReader } from '../src/ledger.ts';
import { PACKAGE_ID, contract } from './fixtures.ts';

/** The synchronizer the simulated participant is connected to, and the one it picks when a request names none. */
export const SYNCHRONIZER_ID = 'sync::fixture';

/** Another synchronizer, which a test can connect the participant to (`connectedSynchronizers`). */
export const OTHER_SYNCHRONIZER_ID = 'other::fixture';

type Payload = NftRules | NftHolding | NftTransferInstruction | NftPreapproval;
type Command = {
  CreateCommand?: { templateId: string; createArguments: NftRules };
  ExerciseCommand?: { templateId: string; contractId: string; choice: string; choiceArgument: Record<string, unknown> };
};

class Refused extends Error {}

/**
 * The argument fields each simulated choice declares. A command must name them all, a `null` for each `None`, so that
 * one built for an older version of a choice fails here.
 */
const CHOICE_FIELDS: Record<string, readonly string[]> = {
  NftRules_DeclareCollection: ['collectionId', 'uniqueness'],
  NftRules_OfferMint: ['receiver', 'item', 'collectionCid', 'requestedAt', 'executeBefore', 'reason', 'preapprovalCid'],
  TransferInstruction_Accept: ['actors', 'extraArgs'],
  TransferFactory_Transfer: ['transfer', 'actors', 'extraArgs'],
  Nft_PublicFetch: ['actors'],
};

/** A Daml `require` (`assertMsg`) failure as Canton's JSON API words it in a submission's cause. */
const assertionFailed = (message: string) =>
  new Refused(
    `Error: Unhandled Daml exception: DA.Exception.AssertionFailed:AssertionFailed@0000{ message = "${message}" }`
  );

const entityOf = (c: ActiveContract) => c.templateId.split(':').pop() as ReferenceTemplate;
const basic = (party: string): Account => ({ owner: party, provider: null, id: '' });

export class SimulatedLedger implements LedgerReader {
  contracts: ActiveContract<Payload>[] = [];
  /** When set, the ledger lets a soulbound item move, so a test can show the runner notices. */
  acceptsSoulboundTransfers = false;
  /** When set, the ledger refuses a soulbound transfer with this text instead, so a test can show the runner notices. */
  soulboundTransferRefusal: string | undefined;
  /** What `/v2/interactive-submission/preferred-packages` answers for each package name. */
  vetted: PackageReference[] = [
    { packageId: PACKAGE_ID, packageName: REFERENCE_PACKAGE_NAME, packageVersion: '0.0.2' },
    { packageId: NFT_INTERFACE_PACKAGE_ID, packageName: NFT_INTERFACE_PACKAGE_NAME, packageVersion: '0.0.1' },
    {
      packageId: TRANSFER_INSTRUCTION_V2_PACKAGE_ID,
      packageName: TRANSFER_INSTRUCTION_V2_PACKAGE_NAME,
      packageVersion: TRANSFER_INSTRUCTION_V2_VERSION,
    },
  ];
  /** The `packageVettingRequirements` of every preferred-packages request, in order. */
  readonly packageRequests: { packageName: string; parties: string[] }[][] = [];
  /** The `synchronizerId` of every preferred-packages request, in order (undefined when it named none). */
  readonly packageRequestSynchronizers: (string | undefined)[] = [];
  /**
   * When set, preferred-packages answers for this synchronizer whatever the request names, so a test can show the
   * verifier notices; `null` leaves the field out of the answer. Otherwise it answers for the synchronizer the request
   * names, else `SYNCHRONIZER_ID`.
   */
  answeredSynchronizerId: string | null | undefined;
  /** When set, preferred-packages answers with this HTTP status, so a test can show a failure to ask. */
  preferredPackagesStatus: number | undefined;
  /** When set, preferred-packages answers its package references in the reverse order of the request. */
  reverseReferences = false;
  /** When set, preferred-packages answers this as `packageReferences`, so a test can show a malformed answer. */
  malformedReferences: unknown;
  /**
   * The synchronizers the participant is connected to. Preferred-packages refuses a request for another one, and a
   * submission to another one fails.
   */
  connectedSynchronizers: string[] = [SYNCHRONIZER_ID];
  /** The synchronizer each contract is assigned to: the one it was created on, `SYNCHRONIZER_ID` when unset. */
  readonly synchronizerOf = new Map<string, string>();
  /** The `packageIdSelectionPreference` of every submission, in order (an empty list when it set none). */
  readonly submittedPreferences: string[][] = [];
  /** The `synchronizerId` of every submission, in order (undefined when it named none). */
  readonly submittedSynchronizers: (string | undefined)[] = [];
  private offset = 0;
  private nextId = 0;

  // LedgerReader, for an in-process Registry reading as the admin.
  async activeContracts(templateRef: string): Promise<ActiveContract[]> {
    const entity = templateRef.split(':').pop();
    return this.contracts.filter((c) => entityOf(c) === entity);
  }

  async contract(contractId: string): Promise<ActiveContract | undefined> {
    return this.contracts.find((c) => c.contractId === contractId);
  }

  /** A `fetch` that answers the Ledger JSON API requests of `LedgerClient`. */
  readonly fetch: typeof fetch = async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    const body = init?.body === undefined ? undefined : JSON.parse(String(init.body));
    const json = (status: number, value: unknown) =>
      new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });
    if (url.pathname === '/v2/state/ledger-end') return json(200, { offset: this.offset });
    if (url.pathname === '/v2/state/active-contracts') return json(200, this.acs(body));
    if (url.pathname === '/v2/interactive-submission/preferred-packages') {
      this.packageRequests.push(body.packageVettingRequirements);
      this.packageRequestSynchronizers.push(body.synchronizerId);
      if (this.preferredPackagesStatus !== undefined) {
        return json(this.preferredPackagesStatus, { code: 'SIMULATED', cause: 'simulated failure' });
      }
      if (body.synchronizerId !== undefined && !this.connectedSynchronizers.includes(body.synchronizerId)) {
        return json(400, { code: 'SIMULATED_NOT_CONNECTED', cause: `not connected to ${body.synchronizerId}` });
      }
      const names = (body.packageVettingRequirements as { packageName: string }[]).map((r) => r.packageName);
      const references = names.map((name) => this.vetted.find((reference) => reference.packageName === name));
      if (references.some((reference) => reference === undefined)) {
        return json(400, { code: 'PACKAGE_SELECTION_FAILED', cause: 'no vetted package for the parties' });
      }
      if (this.reverseReferences) references.reverse();
      const synchronizerId =
        this.answeredSynchronizerId === undefined
          ? (body.synchronizerId ?? SYNCHRONIZER_ID)
          : this.answeredSynchronizerId;
      return json(200, {
        packageReferences: this.malformedReferences === undefined ? references : this.malformedReferences,
        ...(synchronizerId !== null && { synchronizerId }),
      });
    }
    if (url.pathname === '/v2/commands/submit-and-wait-for-transaction') {
      this.submittedPreferences.push(body.commands.packageIdSelectionPreference ?? []);
      this.submittedSynchronizers.push(body.commands.synchronizerId);
      if (
        body.commands.synchronizerId !== undefined &&
        !this.connectedSynchronizers.includes(body.commands.synchronizerId)
      ) {
        return json(400, {
          code: 'SYNCHRONIZER_NOT_CONNECTED',
          cause: `not connected to ${body.commands.synchronizerId}`,
        });
      }
      try {
        return json(200, { transaction: this.submit(body.commands, body.commands.synchronizerId ?? SYNCHRONIZER_ID) });
      } catch (error) {
        if (error instanceof Refused) {
          return json(400, { code: 'DAML_FAILURE', cause: `Interpretation error: ${error.message}` });
        }
        throw error;
      }
    }
    return json(404, { error: `not simulated: ${url.pathname}` });
  };

  private stakeholders(c: ActiveContract<Payload>): string[] {
    const p = c.payload;
    if ('coversTransfers' in p) return [p.admin, ...accountParties(p.admin, p.account)];
    const parties = [p.admin, ...p.operators];
    if ('holding' in p) parties.push(p.holding.account.owner ?? p.admin);
    if ('transfer' in p) parties.push(p.transfer.sender.owner ?? p.admin, p.transfer.receiver.owner ?? p.admin);
    return parties;
  }

  /**
   * The signatories of a contract, as `Reference.daml` declares them: `holdingCustodians` for a holding (the account's
   * parties too unless the item is revocable), the sender's account parties for a transfer instruction.
   */
  signatoriesOf(c: ActiveContract<Payload>): string[] {
    const p = c.payload;
    if ('coversTransfers' in p) return accountParties(p.admin, p.account);
    const parties = [p.admin, ...p.operators];
    if ('holding' in p && p.nft.revocable !== true) parties.push(...accountParties(p.admin, p.holding.account));
    if ('transfer' in p) parties.push(...accountParties(p.admin, p.transfer.sender));
    return [...new Set(parties)];
  }

  private interfaceView(c: ActiveContract<Payload>, interfaceId: string): unknown {
    if (interfaceId === HOLDING_V2 && 'holding' in c.payload) return c.payload.holding;
    if (interfaceId === TRANSFER_INSTRUCTION_V2 && 'transfer' in c.payload) return { transfer: c.payload.transfer };
    return undefined;
  }

  private createdEvent(c: ActiveContract<Payload>, interfaceId?: string) {
    return {
      contractId: c.contractId,
      templateId: c.templateId,
      packageName: c.packageName,
      createArgument: c.payload,
      createdEventBlob: c.createdEventBlob,
      signatories: this.signatoriesOf(c),
      ...(interfaceId !== undefined && {
        interfaceViews: [{ interfaceId, viewValue: this.interfaceView(c, interfaceId) }],
      }),
    };
  }

  private acs(body: { eventFormat: { filtersByParty: Record<string, { cumulative: { identifierFilter: any }[] }> } }) {
    const [party, filters] = Object.entries(body.eventFormat.filtersByParty)[0] ?? [];
    const filter = filters?.cumulative[0]?.identifierFilter;
    const interfaceId: string | undefined = filter?.InterfaceFilter?.value.interfaceId;
    const templateId: string | undefined = filter?.TemplateFilter?.value.templateId;
    return this.contracts
      .filter((c) => party !== undefined && this.stakeholders(c).includes(party))
      .filter((c) =>
        interfaceId !== undefined
          ? this.interfaceView(c, interfaceId) !== undefined
          : entityOf(c) === templateId?.split(':').pop()
      )
      .map((c) => ({
        contractEntry: {
          JsActiveContract: {
            createdEvent: this.createdEvent(c, interfaceId),
            synchronizerId: this.synchronizerOf.get(c.contractId) ?? SYNCHRONIZER_ID,
          },
        },
      }));
  }

  private create<T extends Payload>(entity: ReferenceTemplate, payload: T): ActiveContract<T> {
    const created = contract(entity, `cid-${++this.nextId}`, payload);
    this.contracts.push(created as ActiveContract<Payload>);
    return created;
  }

  private archive(contractId: string): void {
    this.contracts = this.contracts.filter((c) => c.contractId !== contractId);
  }

  private find<T extends Payload>(contractId: string, entity: ReferenceTemplate): ActiveContract<T> {
    const found = this.contracts.find((c) => c.contractId === contractId && entityOf(c) === entity);
    if (found === undefined) throw new Refused(`contract ${contractId} is not an active ${entity}`);
    return found as ActiveContract<T>;
  }

  /** A contract the submitters see, or that is disclosed to the submission. */
  private reachable(contractId: string, actAs: string[], disclosed: { contractId: string }[]): void {
    const c = this.contracts.find((candidate) => candidate.contractId === contractId);
    if (c === undefined) throw new Refused(`contract ${contractId} not found`);
    const sees = this.stakeholders(c).some((party) => actAs.includes(party));
    if (!sees && !disclosed.some((d) => d.contractId === contractId)) {
      throw new Refused(`contract ${contractId} is neither visible nor disclosed`);
    }
  }

  private submit(
    commands: { commands: Command[]; actAs: string[]; disclosedContracts: { contractId: string }[] },
    synchronizerId: string
  ) {
    const before = new Set(this.contracts.map((c) => c.contractId));
    const { actAs, disclosedContracts: disclosed } = commands;
    const events: unknown[] = [];
    for (const command of commands.commands) {
      if (command.CreateCommand !== undefined) {
        const args = command.CreateCommand.createArguments;
        if (![args.admin, ...args.operators].every((p) => actAs.includes(p)))
          throw new Refused('missing authorization');
        this.create('NftRules', args);
        continue;
      }
      const exercise = command.ExerciseCommand;
      if (exercise === undefined) throw new Refused('unknown command');
      const arg = exercise.choiceArgument;
      const given = Object.keys(arg).sort().join(', ');
      const declared = CHOICE_FIELDS[exercise.choice]?.toSorted().join(', ');
      if (declared !== undefined && given !== declared) {
        throw new Refused(`${exercise.choice} takes ${declared}, not ${given}`);
      }
      this.reachable(exercise.contractId, actAs, disclosed);
      const assigned = this.synchronizerOf.get(exercise.contractId) ?? SYNCHRONIZER_ID;
      if (assigned !== synchronizerId) throw new Refused(`contract ${exercise.contractId} is on ${assigned}`);
      switch (exercise.choice) {
        case 'NftRules_DeclareCollection': {
          const rules = this.find<NftRules>(exercise.contractId, 'NftRules');
          if (!actAs.includes(rules.payload.admin)) throw new Refused('missing authorization');
          this.archive(rules.contractId);
          this.create('NftRules', {
            ...rules.payload,
            collections: [...rules.payload.collections, [arg.collectionId as string, arg.uniqueness]],
          });
          break;
        }
        case 'NftRules_OfferMint': {
          const rules = this.find<NftRules>(exercise.contractId, 'NftRules');
          const item = arg.item as NftItem;
          this.create('NftTransferInstruction', {
            admin: rules.payload.admin,
            operators: rules.payload.operators,
            transfer: {
              sender: { owner: null, provider: null, id: 'cip-112/mint' },
              receiver: arg.receiver as Account,
              amount: '1.0',
              instrumentId: item.instrumentId,
              requestedAt: arg.requestedAt as string,
              executeBefore: arg.executeBefore as string,
              inputHoldingCids: [],
              meta: { values: {} },
            },
            mintItem: item,
          });
          break;
        }
        case 'TransferInstruction_Accept': {
          if (exercise.templateId !== TRANSFER_INSTRUCTION_V2) throw new Refused('not the V2 interface');
          const instruction = this.find<NftTransferInstruction>(exercise.contractId, 'NftTransferInstruction');
          const receiver = instruction.payload.transfer.receiver.owner as string;
          if (JSON.stringify(arg.actors) !== JSON.stringify([receiver]) || !actAs.includes(receiver)) {
            throw new Refused('actors: must be the receiver');
          }
          const context = (arg.extraArgs as { context: { values: Record<string, { value: string }> } }).context;
          const rulesCid = context.values[RULES_CONTEXT_KEY]?.value;
          if (rulesCid === undefined) throw new Refused('the choice context has no rules');
          this.reachable(rulesCid, actAs, disclosed);
          this.archive(instruction.contractId);
          const { mintItem, transfer } = instruction.payload;
          if (mintItem !== null) {
            this.create('NftHolding', {
              admin: instruction.payload.admin,
              operators: instruction.payload.operators,
              holding: {
                account: basic(receiver),
                instrumentId: mintItem.instrumentId,
                amount: '1.0',
                lock: null,
                meta: mintItem.meta,
              },
              nft: mintItem.nft,
            });
          } else {
            const lockedCid = transfer.inputHoldingCids[0] as string;
            this.reachable(lockedCid, actAs, disclosed);
            const locked = this.find<NftHolding>(lockedCid, 'NftHolding');
            this.archive(lockedCid);
            this.create('NftHolding', {
              ...locked.payload,
              holding: { ...locked.payload.holding, account: basic(receiver), lock: null },
            });
          }
          break;
        }
        case 'TransferFactory_Transfer': {
          if (exercise.templateId !== TRANSFER_FACTORY_V2) throw new Refused('not the V2 interface');
          const rules = this.find<NftRules>(exercise.contractId, 'NftRules');
          const transfer = arg.transfer as Transfer;
          const { context } = arg.extraArgs as { context: { values: Record<string, unknown> } };
          if (PREAPPROVAL_CONTEXT_KEY in context.values) throw new Refused('direct transfers are not simulated');
          const inputCid = transfer.inputHoldingCids[0] as string;
          const input = this.find<NftHolding>(inputCid, 'NftHolding');
          if (!actAs.includes(input.payload.holding.account.owner as string))
            throw new Refused('missing authorization');
          if (input.payload.nft.mode !== 'NftMode_Transferable' && this.soulboundTransferRefusal !== undefined) {
            throw new Refused(this.soulboundTransferRefusal);
          }
          if (input.payload.nft.mode !== 'NftMode_Transferable' && !this.acceptsSoulboundTransfers) {
            throw assertionFailed(SOULBOUND_TRANSFER_REFUSAL);
          }
          this.archive(inputCid);
          const locked = this.create('NftHolding', {
            ...input.payload,
            holding: {
              ...input.payload.holding,
              lock: { holders: [rules.payload.admin], expiresAt: null, expiresAfter: null, context: 'transfer offer' },
            },
          });
          this.create('NftTransferInstruction', {
            admin: rules.payload.admin,
            operators: rules.payload.operators,
            transfer: { ...transfer, inputHoldingCids: [locked.contractId] },
            mintItem: null,
          });
          break;
        }
        case 'Nft_PublicFetch': {
          if (exercise.templateId !== NFT_INTERFACE) throw new Refused('not the Nft interface');
          const item = this.find<NftHolding>(exercise.contractId, 'NftHolding');
          events.push({
            ExercisedEvent: {
              contractId: item.contractId,
              templateId: item.templateId,
              interfaceId: NFT_INTERFACE,
              choice: 'Nft_PublicFetch',
              exerciseResult: {
                holdingView: item.payload.holding,
                nftView: item.payload.nft,
                signatories: this.signatoriesOf(item as ActiveContract<Payload>),
              },
            },
          });
          break;
        }
        default:
          throw new Refused(`choice ${exercise.choice} is not simulated`);
      }
    }
    for (const c of this.contracts) {
      if (before.has(c.contractId)) continue;
      this.synchronizerOf.set(c.contractId, synchronizerId);
      if (this.stakeholders(c).some((party) => actAs.includes(party))) {
        events.push({ CreatedEvent: this.createdEvent(c) });
      }
    }
    this.offset += 1;
    return { updateId: `update-${this.offset}`, offset: this.offset, synchronizerId, events };
  }
}
