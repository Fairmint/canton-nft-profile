// SPDX-License-Identifier: Apache-2.0

import {
  BURN_ACCOUNT_ID,
  NFT_NAME_KEY,
  NO_OWNER_V1,
  PREAPPROVAL_CONTEXT_KEY,
  REFERENCE_NAMES,
  RULES_CONTEXT_KEY,
  accountParties,
  isReferenceTemplate,
  SOULBOUND_TRANSFER_REFUSAL,
  parseNftInstrumentId,
  templateRef,
  type Account,
  type ChoiceContextData,
  type Lock,
  type NftAllocation,
  type NftHolding,
  type NftItem,
  type NftPreapproval,
  type NftRules,
  type NftTransferInstruction,
  type Party,
  type ReferenceTemplate,
  type TemplateNames,
} from './daml.ts';
import { LedgerError, type ActiveContract, type ActiveContractsOptions, type LedgerReader } from './ledger.ts';

/** The token-standard APIs and the minor version of each that the reference package speaks. */
export type SupportedApis = Record<string, number>;

/**
 * Minor versions: of the OpenAPI document for an API with an off-ledger part (token-metadata-v1 1.2.0,
 * transfer-instruction-v1 1.1.0, transfer-instruction-v2, allocation-instruction-v2 and allocation-v2 1.0.0 at the
 * `spliceRef` pinned in `splice-dars.json`), and of the Daml package the DAR depends on for the holding interfaces,
 * which have no OpenAPI document (1.0.0).
 */
const METADATA_AND_HOLDINGS: SupportedApis = {
  'splice-api-token-metadata-v1': 2,
  'splice-api-token-holding-v1': 0,
  'splice-api-token-holding-v2': 0,
};

/** Mint offers and burns use the transfer-instruction APIs, so a soulbound item lists them too. */
const TRANSFER_INSTRUCTIONS: SupportedApis = {
  'splice-api-token-transfer-instruction-v1': 1,
  'splice-api-token-transfer-instruction-v2': 0,
};

/** Delivery versus payment, for transferable items only. */
const ALLOCATIONS: SupportedApis = {
  'splice-api-token-allocation-instruction-v2': 0,
  'splice-api-token-allocation-v2': 0,
};

/** Everything the registry serves. */
export const REGISTRY_SUPPORTED_APIS: SupportedApis = {
  ...METADATA_AND_HOLDINGS,
  ...TRANSFER_INSTRUCTIONS,
  ...ALLOCATIONS,
};

/** A soulbound item lists only the APIs its mints and burns use (profile CIP, section 5). */
export const SOULBOUND_SUPPORTED_APIS: SupportedApis = { ...METADATA_AND_HOLDINGS, ...TRANSFER_INSTRUCTIONS };

/** The answer for an instrument that is unknown, no longer issued, withheld or not this registry's: always the same. */
export const INSTRUMENT_NOT_FOUND = 'instrument not found';

export class RegistryError extends Error {
  readonly status: 400 | 404 | 409;
  constructor(status: 400 | 404 | 409, message: string) {
    super(message);
    this.name = 'RegistryError';
    this.status = status;
  }
}

export interface Instrument {
  id: string;
  name: string;
  symbol: string;
  totalSupply: string;
  totalSupplyAsOf: string;
  decimals: number;
  supportedApis: SupportedApis;
  /** The account inputs a wallet shows in its transfer and allocation forms. */
  accountInputFieldsToShow?: ('provider' | 'accountId')[];
  /** The deprecated form of `accountInputFieldsToShow`, for wallets that read only it. */
  showAccountInputFields?: boolean;
}

/** In `listedCollections`: every collection that is not withheld. A collection with this id cannot be listed alone. */
export const ALL_COLLECTIONS = '*';

/** What one page of `listInstruments` asks an `InstrumentSource` for. */
export interface InstrumentQuery {
  /** Only ids after this one, in the order of JavaScript's `<` on strings (UTF-16 code units). */
  afterId: string | undefined;
  /** At most this many entries, the first ones in that order, sorted. */
  limit: number;
  /** The collections to list; `all` is every one but those in `withheld`. */
  collections: 'all' | ReadonlySet<string>;
  withheld: ReadonlySet<string>;
}

/**
 * Where the registry's metadata comes from. The default reads every item from the ledger for each answer; a large or
 * busy registry passes its own index (`RegistryOptions.instruments`). `instrumentOf` makes the entry of an item.
 */
export interface InstrumentSource {
  /**
   * The entry of one item, held or offered; `undefined` when there is none. The registry also asks for items of
   * withheld collections and discards the answer, so that a lookup takes as long, and fails in the same way, for them
   * as for an unknown id. So answer both alike.
   */
  get(id: string): Promise<Instrument | undefined>;
  list(query: InstrumentQuery): Promise<Instrument[]>;
}

export interface DisclosedContract {
  templateId: string;
  contractId: string;
  createdEventBlob: string;
  synchronizerId: string;
  debugPackageName?: string;
  debugPayload?: unknown;
  debugCreatedAt?: string;
}

export interface ChoiceContext {
  choiceContextData: ChoiceContextData;
  disclosedContracts: DisclosedContract[];
}

export interface FactoryWithChoiceContext {
  factoryId: string;
  choiceContext: ChoiceContext;
}

export interface TransferFactoryWithChoiceContext extends FactoryWithChoiceContext {
  transferKind: 'self' | 'direct' | 'offer';
}

export interface RegistryOptions {
  ledger: LedgerReader;
  /** The registry party: `NftRules.admin` and `instrumentId.admin` of every item served. */
  adminParty: Party;
  /**
   * Collections whose items `listInstruments` returns. Every other item is private: it is not listed, and a lookup by
   * its id still answers, so a wallet that holds it can read `decimals` and `supportedApis` (profile CIP, section 9).
   * `*` (`ALL_COLLECTIONS`) lists every collection that is not withheld, including those declared later.
   */
  listedCollections?: Iterable<string>;
  /**
   * Collections the registry answers nothing for: their items are neither listed nor found by id, and every route that
   * names a contract of one of their items (a transfer instruction, a holding, an allocation) answers as for a contract
   * that does not exist. A withheld collection's id is still in the disclosed rules contract (see the README).
   */
  withheldCollections?: Iterable<string>;
  /**
   * The operators of the rules contract to use when the contracts a request names do not decide it: a receipt
   * allocation names none, and an instruction or allocation may have operators that were replaced. Needed only when the
   * admin has several rules contracts.
   */
  operators?: Party[];
  /** The Daml package name of a renamed copy of the reference package; default `NftProfileReference-v01`. */
  packageName?: string;
  /** The Daml module of its templates; default `Nft.Profile.Reference`. */
  moduleName?: string;
  /** Where metadata comes from; default the ledger, read afresh. */
  instruments?: InstrumentSource;
  now?: () => Date;
}

/**
 * How far a lock's expiry must lie ahead of this server's clock for the server to refuse the locked item. Closer than
 * this the ledger decides, because its clock may already be past the expiry. A pre-approval this close to its expiry is
 * not used, because the transfer would be refused after it.
 */
const CLOCK_SKEW_MS = 60_000;

/**
 * How long one transfer request reads pre-approvals. Anybody can create one that names this registry, and the caller is
 * not authenticated, so the read needs a bound. After it the answer is an offer.
 */
const PREAPPROVALS_READ_MS = 5_000;

/** The most allocations a settlement request may name, and the most items a settlement or allocation request may send. */
export const MAX_REQUEST_ENTRIES = 100;

/** How many contracts one request reads from the ledger at the same time. */
const CONCURRENT_READS = 10;

/** Wallet-facing logic of the reference registry: the CIP-0056 and CIP-0112 off-ledger API over the ledger's state. */
export class Registry {
  private readonly ledger: LedgerReader;
  private readonly admin: Party;
  private readonly listed: 'all' | ReadonlySet<string>;
  private readonly withheld: ReadonlySet<string>;
  private readonly operators: Party[] | undefined;
  private readonly names: TemplateNames;
  private readonly instruments: InstrumentSource;
  private readonly now: () => Date;

  constructor(options: RegistryOptions) {
    this.ledger = options.ledger;
    this.admin = options.adminParty;
    const listed = new Set(options.listedCollections ?? []);
    this.listed = listed.has(ALL_COLLECTIONS) ? 'all' : listed;
    this.withheld = new Set(options.withheldCollections ?? []);
    this.operators = options.operators;
    this.names = {
      packageName: options.packageName ?? REFERENCE_NAMES.packageName,
      moduleName: options.moduleName ?? REFERENCE_NAMES.moduleName,
    };
    this.instruments = options.instruments ?? new LedgerInstruments(() => this.scanInstruments());
    this.now = options.now ?? (() => new Date());
  }

  /** Reads the ledger end and the rules, and throws when the registry cannot answer from them. */
  async checkReady(): Promise<void> {
    await this.ledger.ledgerEnd?.();
    await this.allRules();
  }

  // Metadata (token-metadata-v1)

  info(): { adminId: Party; supportedApis: SupportedApis } {
    return { adminId: this.admin, supportedApis: { ...REGISTRY_SUPPORTED_APIS } };
  }

  /** Listed items only, ordered by id. The page token is the last id of the previous page. */
  async listInstruments(
    pageSize: number,
    pageToken: string | undefined
  ): Promise<{
    instruments: Instrument[];
    nextPageToken?: string;
  }> {
    const found = await this.instruments.list({
      afterId: pageToken,
      limit: pageSize + 1, // One more than the page shows whether there is a next page.
      collections: this.listed,
      withheld: this.withheld,
    });
    // An index with a mistake must not make a private item public.
    if (!found.every((instrument) => this.isListed(instrument.id))) {
      throw new Error('RegistryOptions.instruments: list returned an item of a collection the query does not name');
    }
    const instruments = found.slice(0, pageSize);
    const last = instruments[instruments.length - 1];
    return found.length > pageSize && last !== undefined ? { instruments, nextPageToken: last.id } : { instruments };
  }

  /** The given collections that no rules contract of the registry declares, such as a misspelled one. */
  async undeclaredCollections(collectionIds: Iterable<string>): Promise<string[]> {
    const all = await this.ownContracts<NftRules>('NftRules');
    const declared = new Set(all.flatMap((rules) => rules.payload.collections.map(([id]) => id)));
    return [...collectionIds].filter((id) => !declared.has(id));
  }

  /** Any item that exists and is not withheld, listed or not. Every other id gets the same 404. */
  async getInstrument(id: string): Promise<Instrument> {
    const instrument = await this.knownInstrument(id);
    if (instrument === undefined) throw new RegistryError(404, INSTRUMENT_NOT_FOUND);
    return instrument;
  }

  /**
   * The entry of an item that exists and is not withheld. A withheld item is looked up too, so that neither the time
   * nor a ledger failure tells it from an unknown one.
   */
  private async knownInstrument(id: string): Promise<Instrument | undefined> {
    if (parseNftInstrumentId(id) === undefined) return undefined;
    const instrument = await this.instruments.get(id);
    return this.isWithheld(id) ? undefined : instrument;
  }

  /** Whether the instrument id is an item of a withheld collection. */
  private isWithheld(id: string): boolean {
    const parsed = parseNftInstrumentId(id);
    return parsed !== undefined && this.withheld.has(parsed.collectionId);
  }

  /** Whether an allocation sends or receives an item of a withheld collection. */
  private allocationWithheld(allocation: NftAllocation): boolean {
    return allocation.allocation.transferLegSides.some((leg) => this.isWithheld(leg.instrumentId));
  }

  private isListed(id: string): boolean {
    const parsed = parseNftInstrumentId(id);
    return parsed !== undefined && isListedCollection(this.listed, this.withheld, parsed.collectionId);
  }

  /**
   * Every item of the registry: each held item, and each item a pending mint offer would issue, so a wallet can show an
   * offer before it is accepted. A held item's content wins over the offer's.
   *
   * An accepted offer moves an item from the instructions to the holdings. Both are read at one offset, and the
   * instructions first, so that a ledger reader without `ledgerEnd` does not miss an item accepted between the reads.
   */
  private async scanInstruments(): Promise<Map<string, Instrument>> {
    const asOf = this.now().toISOString();
    const offset = await this.ledger.ledgerEnd?.();
    const options: ActiveContractsOptions = { includeBlobs: false, ...(offset !== undefined && { offset }) };
    const instructions = await this.ownContracts<NftTransferInstruction>('NftTransferInstruction', options);
    const holdings = await this.ownContracts<NftHolding>('NftHolding', options);
    const instruments = new Map<string, Instrument>();
    for (const { payload } of instructions) {
      if (payload.mintItem != null && payload.mintItem.instrumentId.admin === this.admin) {
        instruments.set(payload.mintItem.instrumentId.id, instrumentOf(payload.mintItem, false, asOf));
      }
    }
    for (const { payload } of holdings) {
      if (payload.holding.instrumentId.admin !== this.admin) continue;
      const item: NftItem = {
        instrumentId: payload.holding.instrumentId,
        meta: payload.holding.meta,
        nft: payload.nft,
      };
      instruments.set(item.instrumentId.id, instrumentOf(item, true, asOf));
    }
    return instruments;
  }

  // Transfer factory (transfer-instruction-v1 and v2)

  /**
   * The rules contract is the factory and the event log, and is disclosed because the sender does not see it. The
   * transfer kind follows the reference's `transferImpl`: a burn and a transfer whose actors include every party of the
   * receiving account complete at once, with no context. So does a transfer to a receiver whose pre-approval covers it,
   * which the context names and the answer discloses. Any other transfer is an offer. What `transferImpl` would refuse
   * is refused here where the request and the item show it: another instrument or sender than the item's, a locked
   * item, a burn the rules do not accept, a special receiving account other than the burn account, a self-transfer and
   * a transfer of a soulbound item.
   */
  async transferFactory(
    version: 'v1' | 'v2',
    body: unknown,
    excludeDebugFields: boolean
  ): Promise<TransferFactoryWithChoiceContext> {
    const args = choiceArguments(body);
    const transfer = objectField(args, 'transfer', 'choiceArguments');
    const instrumentId = objectField(transfer, 'instrumentId', 'choiceArguments.transfer');
    if (stringField(instrumentId, 'admin', 'choiceArguments.transfer.instrumentId') !== this.admin) {
      throw new RegistryError(400, 'choiceArguments.transfer.instrumentId.admin: is not this registry');
    }
    const instrumentIdText = stringField(instrumentId, 'id', 'choiceArguments.transfer.instrumentId');
    if (version === 'v1' && stringField(args, 'expectedAdmin', 'choiceArguments') !== this.admin) {
      throw new RegistryError(400, 'choiceArguments.expectedAdmin: is not this registry');
    }
    const sender = accountOf(version, transfer, 'sender');
    const receiver = accountOf(version, transfer, 'receiver');
    const inputs = stringList(transfer, 'inputHoldingCids', 'choiceArguments.transfer');
    if (inputs.length !== 1) {
      throw new RegistryError(
        400,
        'choiceArguments.transfer.inputHoldingCids: must name exactly one holding, the item'
      );
    }
    const holding = await this.ownContract<NftHolding>('NftHolding', inputs[0] as string);
    if (holding === undefined || this.isWithheld(holding.payload.holding.instrumentId.id)) {
      throw new RegistryError(400, 'choiceArguments.transfer.inputHoldingCids: is not an active item of this registry');
    }
    const item = holding.payload.holding;
    if (item.instrumentId.id !== instrumentIdText || !sameAccount(item.account, sender)) {
      throw new RegistryError(
        400,
        "choiceArguments.transfer.inputHoldingCids: the holding is not of the transfer's instrument and sender account"
      );
    }
    if (this.isLocked(item.lock)) {
      throw new RegistryError(400, 'choiceArguments.transfer.inputHoldingCids: the holding is locked');
    }
    const rules = await this.rulesOf(
      holding.payload.operators,
      "choiceArguments.transfer.inputHoldingCids: the holding's operators differ from the registry's; the registry has not moved the item to its current operators"
    );
    const burn = isBurnAccount(receiver);
    if (burn && !rules.payload.burnsAccepted) {
      throw new RegistryError(400, 'choiceArguments.transfer.receiver: this registry does not accept burns');
    }
    if (!burn && receiver.owner === null) {
      throw new RegistryError(400, 'choiceArguments.transfer.receiver: must be a regular account or the burn account');
    }
    if (!burn && holding.payload.nft.mode !== 'NftMode_Transferable') {
      throw new RegistryError(400, SOULBOUND_TRANSFER_REFUSAL);
    }
    if (!burn && sameAccount(sender, receiver)) {
      throw new RegistryError(
        400,
        'choiceArguments.transfer.receiver: an item cannot be transferred to its own account (a self-transfer splits or merges holdings)'
      );
    }
    // Splice's V1 wrapper transfers as the sender alone, so it cannot act for an account with another provider.
    if (version === 'v1' && accountParties(this.admin, sender).some((party) => party !== sender.owner)) {
      throw new RegistryError(400, 'choiceArguments.transfer.sender: the account has a provider; use the V2 interface');
    }
    let transferKind: TransferFactoryWithChoiceContext['transferKind'] = 'offer';
    if (burn) {
      transferKind = 'direct';
    } else {
      const actors = version === 'v2' ? stringList(args, 'actors', 'choiceArguments') : [sender.owner];
      if (accountParties(this.admin, receiver).every((party) => actors.includes(party))) {
        transferKind = receiver.owner === sender.owner ? 'self' : 'direct';
      }
    }
    const values: ChoiceContextData['values'] = {};
    const disclosed: ActiveContract[] = [rules];
    if (transferKind === 'offer') {
      const preapproval = await this.transferPreapproval(receiver, item.instrumentId.id, rules.payload.operators);
      if (preapproval !== undefined) {
        transferKind = 'direct';
        values[PREAPPROVAL_CONTEXT_KEY] = { tag: 'AV_ContractId', value: preapproval.contractId };
        disclosed.push(preapproval);
      }
    }
    return {
      factoryId: rules.contractId,
      transferKind,
      choiceContext: {
        choiceContextData: { values },
        disclosedContracts: disclosed.map((contract) => disclose(contract, excludeDebugFields)),
      },
    };
  }

  /**
   * The receiver's pre-approval that covers the transfer, as `NftPreapproval_Accept` checks it: the one that stays
   * valid longest. The ledger refuses a transfer that names one that does not fit, so in doubt there is none.
   *
   * When the pre-approvals cannot all be read in time, the answer is an offer, which is always valid. Their number may
   * also exceed what the participant returns, and a version of the package before 0.1.0 has no such template.
   */
  private async transferPreapproval(
    receiver: Account,
    instrumentId: string,
    operators: Party[]
  ): Promise<ActiveContract<NftPreapproval> | undefined> {
    const collectionId = parseNftInstrumentId(instrumentId)?.collectionId;
    if (collectionId === undefined) return undefined;
    let all: ActiveContract<NftPreapproval>[];
    try {
      all = await this.ownContracts<NftPreapproval>('NftPreapproval', {
        signal: AbortSignal.timeout(PREAPPROVALS_READ_MS),
      });
    } catch (error) {
      if (!(error instanceof LedgerError)) throw error;
      console.error(`ledger: pre-approvals not read, answering with an offer: ${error.message}`);
      return undefined;
    }
    const earliest = this.now().getTime() + CLOCK_SKEW_MS;
    return all
      .filter(
        ({ payload }) =>
          payload.coversTransfers &&
          sameAccount(payload.account, receiver) &&
          (payload.operators == null || operatorsKey(payload.operators) === operatorsKey(operators)) &&
          (payload.collectionIds == null || payload.collectionIds.includes(collectionId)) &&
          expiryOf(payload) > earliest
      )
      .reduce<ActiveContract<NftPreapproval> | undefined>(
        (best, next) => (best === undefined || expiryOf(next.payload) > expiryOf(best.payload) ? next : best),
        undefined
      );
  }

  // Transfer instructions: mint offers and pending transfers (transfer-instruction-v1 and v2)

  /**
   * Accept, reject and withdraw all read the rules from `nft-profile-reference/rules` (`eventLogFromContext`). The
   * rules and the locked holding, which the receiver does not see, are disclosed. A mint offer locks no holding. The
   * choices accept any rules of the registry, so an instruction opened before a change of operators is served too.
   */
  async transferInstructionContext(transferInstructionId: string, excludeDebugFields: boolean): Promise<ChoiceContext> {
    const instruction = await this.ownContract<NftTransferInstruction>('NftTransferInstruction', transferInstructionId);
    if (instruction === undefined || this.isWithheld(instruction.payload.transfer.instrumentId.id)) {
      throw new RegistryError(404, 'transfer instruction not found');
    }
    const rules = await this.anyRules(instruction.payload.operators);
    const locked = await this.activeContracts(instruction.payload.transfer.inputHoldingCids);
    return rulesContext(rules, locked, excludeDebugFields);
  }

  // Allocations (allocation-instruction-v2 and allocation-v2)

  /**
   * `AllocationFactory_Allocate` needs no context; the rules are the factory and are disclosed. A receipt allocation
   * names no input holding, so the request must at least name existing items of this registry in its legs, as a lookup
   * by id does: the admin party alone, which `info` publishes, does not get the rules contract.
   */
  async allocationFactory(body: unknown, excludeDebugFields: boolean): Promise<FactoryWithChoiceContext> {
    const args = choiceArguments(body);
    const allocation = objectField(args, 'allocation', 'choiceArguments');
    if (stringField(allocation, 'admin', 'choiceArguments.allocation') !== this.admin) {
      throw new RegistryError(400, 'choiceArguments.allocation.admin: is not this registry');
    }
    const legs = allocation.transferLegSides;
    if (
      !Array.isArray(legs) ||
      legs.length === 0 ||
      !legs.every((leg) => isObject(leg) && typeof leg.instrumentId === 'string')
    ) {
      throw new RegistryError(400, 'choiceArguments.allocation.transferLegSides: must be a non-empty list of legs');
    }
    const legIds = new Set(legs.map((leg) => leg.instrumentId as string));
    if (legIds.size > MAX_REQUEST_ENTRIES) {
      throw new RegistryError(
        400,
        `choiceArguments.allocation.transferLegSides: must name at most ${MAX_REQUEST_ENTRIES} items`
      );
    }
    const known = await Promise.all([...legIds].map((id) => this.knownInstrument(id)));
    if (known.includes(undefined)) {
      throw new RegistryError(400, 'choiceArguments.allocation.transferLegSides: must name items of this registry');
    }
    const inputs = stringList(args, 'inputHoldingCids', 'choiceArguments');
    if (inputs.length > legIds.size) {
      throw new RegistryError(400, 'choiceArguments.inputHoldingCids: must name one holding for each item sent');
    }
    const holdings = await mapInGroups(inputs, async (id) => {
      const holding = await this.ownContract<NftHolding>('NftHolding', id);
      if (holding === undefined || this.isWithheld(holding.payload.holding.instrumentId.id)) {
        throw new RegistryError(400, 'choiceArguments.inputHoldingCids: is not an active item of this registry');
      }
      if (!legIds.has(holding.payload.holding.instrumentId.id)) {
        throw new RegistryError(
          400,
          "choiceArguments.inputHoldingCids: the holding is not a sent instrument in the authorizer's account"
        );
      }
      if (holding.payload.nft.mode !== 'NftMode_Transferable') {
        throw new RegistryError(400, SOULBOUND_TRANSFER_REFUSAL);
      }
      return holding;
    });
    const operatorSets = new Map(
      holdings.map(({ payload }) => [operatorsKey(payload.operators), payload.operators] as const)
    );
    let rules: ActiveContract<NftRules> | undefined;
    for (const operators of operatorSets.values()) {
      rules = await this.rulesOf(
        operators,
        "choiceArguments.inputHoldingCids: the holding's operators differ from the registry's; the registry has not moved the item to its current operators"
      );
    }
    if (operatorSets.size > 1) {
      throw new RegistryError(400, 'choiceArguments.inputHoldingCids: the items belong to different rules contracts');
    }
    rules ??= await this.anyRules();
    return {
      factoryId: rules.contractId,
      choiceContext: { choiceContextData: { values: {} }, disclosedContracts: [disclose(rules, excludeDebugFields)] },
    };
  }

  /**
   * `SettlementFactory_SettleBatch` builds its own context on the ledger (the rules and the batch's
   * `NftSettlementBatch`), so the response's context is empty. The executors do not see the sent items' locked holdings
   * or the allocated items the batch delivers, so those are disclosed with the rules.
   *
   * Every allocation costs ledger reads, and the caller is not authenticated. So their number is limited, a few are
   * read at a time, and the first one that is not this registry's ends the request.
   */
  async settlementFactory(body: unknown, excludeDebugFields: boolean): Promise<FactoryWithChoiceContext> {
    const args = choiceArguments(body);
    const allocationsField = args.allocations;
    if (!Array.isArray(allocationsField) || allocationsField.length === 0) {
      throw new RegistryError(400, 'choiceArguments.allocations: must be a non-empty list');
    }
    if (allocationsField.length > MAX_REQUEST_ENTRIES) {
      throw new RegistryError(400, `choiceArguments.allocations: must name at most ${MAX_REQUEST_ENTRIES} allocations`);
    }
    const allocationIds = allocationsField.map((entry, index) => {
      if (!isObject(entry) || typeof entry.allocationCid !== 'string') {
        throw new RegistryError(400, `choiceArguments.allocations[${index}].allocationCid: must be a contract id`);
      }
      return entry.allocationCid;
    });
    if (new Set(allocationIds).size < allocationIds.length) {
      throw new RegistryError(400, 'choiceArguments.allocations: must not name an allocation twice');
    }
    const allocations = await mapInGroups(allocationIds, async (id) => {
      const allocation = await this.ownContract<NftAllocation>('NftAllocation', id);
      if (allocation === undefined || this.allocationWithheld(allocation.payload)) {
        throw new RegistryError(400, `choiceArguments.allocations: ${id} is not an active allocation of this registry`);
      }
      return allocation;
    });
    // Each sent item is two contracts to read: its locked holding and its content.
    const inputs = allocations.flatMap((allocation) => allocationInputs(allocation.payload));
    if (inputs.length > 2 * MAX_REQUEST_ENTRIES) {
      throw new RegistryError(400, `choiceArguments.allocations: must send at most ${MAX_REQUEST_ENTRIES} items`);
    }
    const operatorSets = new Set(allocations.map((allocation) => operatorsKey(allocation.payload.operators)));
    if (operatorSets.size > 1) {
      throw new RegistryError(400, 'choiceArguments.allocations: the allocations belong to different rules contracts');
    }
    const rules = await this.rulesOf(
      (allocations[0] as ActiveContract<NftAllocation>).payload.operators,
      "choiceArguments.allocations: the allocations' operators differ from the registry's; withdraw or cancel them and allocate again"
    );
    const extra = await this.activeContracts(inputs);
    return {
      factoryId: rules.contractId,
      choiceContext: {
        choiceContextData: { values: {} },
        disclosedContracts: dedupe([rules, ...extra]).map((contract) => disclose(contract, excludeDebugFields)),
      },
    };
  }

  /**
   * Withdraw and cancel read the rules from `nft-profile-reference/rules` while the sent items are still locked
   * (`releaseAllocation`). The rules, the locked holdings and the allocated items are disclosed. The choices accept any
   * rules of the registry, so an allocation made before a change of operators can be ended.
   */
  async allocationContext(allocationId: string, excludeDebugFields: boolean): Promise<ChoiceContext> {
    const allocation = await this.ownContract<NftAllocation>('NftAllocation', allocationId);
    if (allocation === undefined || this.allocationWithheld(allocation.payload)) {
      throw new RegistryError(404, 'allocation not found');
    }
    const rules = await this.anyRules(allocation.payload.operators);
    const extra = await this.activeContracts(allocationInputs(allocation.payload));
    return rulesContext(rules, extra, excludeDebugFields);
  }

  /** The reference's `isUnlocked`, negated, except that a lock about to expire is left to the ledger. */
  private isLocked(lock: Lock | null | undefined): boolean {
    if (lock == null) return false;
    return lock.expiresAt == null || Date.parse(lock.expiresAt) > this.now().getTime() + CLOCK_SKEW_MS;
  }

  // Ledger reads

  /**
   * The rules contract with exactly the given operators. The factories need it: `transferImpl`, `allocateImpl` for a
   * sent item and `settleBatchImpl` refuse a holding or allocation with other operators than the rules'. `mismatch` is
   * the refusal when the registry has rules, but none with these operators.
   */
  private async rulesOf(operators: Party[], mismatch: string): Promise<ActiveContract<NftRules>> {
    const all = await this.allRules();
    const matching = withOperators(all, operators);
    if (matching.length === 0) throw new RegistryError(400, mismatch);
    return onlyRules(matching);
  }

  /**
   * A rules contract for a choice that accepts any of the registry's (`registryEventLog` compares only the admin, and a
   * receipt allocation takes the operators of the rules it is made with): the one with the given operators, else the
   * one with the configured operators, else the only one.
   */
  private async anyRules(operators?: Party[]): Promise<ActiveContract<NftRules>> {
    const all = await this.allRules();
    for (const wanted of [operators, this.operators]) {
      const matching = wanted === undefined ? [] : withOperators(all, wanted);
      if (matching.length > 0) return onlyRules(matching);
    }
    return onlyRules(all);
  }

  /** Every rules contract of the admin, at least one. */
  private async allRules(): Promise<ActiveContract<NftRules>[]> {
    const all = await this.ownContracts<NftRules>('NftRules');
    if (all.length === 0) throw new RegistryError(404, 'the registry has no NftRules contract');
    return all;
  }

  /** The admin's active contracts of one template of the reference package, administered by this admin. */
  private async ownContracts<T extends { admin: Party }>(
    entity: ReferenceTemplate,
    options?: ActiveContractsOptions
  ): Promise<ActiveContract<T>[]> {
    const contracts = await this.ledger.activeContracts(templateRef(entity, this.names), options);
    return contracts.filter(
      (contract): contract is ActiveContract<T> =>
        isReferenceTemplate(contract, entity, this.names) && (contract.payload as T).admin === this.admin
    );
  }

  /** One active contract of a template of the reference package administered by this admin, by contract id. */
  private async ownContract<T extends { admin: Party }>(
    entity: ReferenceTemplate,
    contractId: string
  ): Promise<ActiveContract<T> | undefined> {
    const contract = await this.ledger.contract(contractId);
    if (contract === undefined || !isReferenceTemplate(contract, entity, this.names)) return undefined;
    return (contract.payload as T).admin === this.admin ? (contract as ActiveContract<T>) : undefined;
  }

  /**
   * The active contracts among the given ids, of any template of the reference package: a locked holding whose lock
   * expired may have moved on, and then is no longer disclosed.
   */
  private async activeContracts(contractIds: string[]): Promise<ActiveContract[]> {
    const contracts = await mapInGroups([...new Set(contractIds)], (id) => this.ledger.contract(id));
    return contracts.filter(
      (contract): contract is ActiveContract =>
        contract !== undefined &&
        (isReferenceTemplate(contract, 'NftHolding', this.names) ||
          isReferenceTemplate(contract, 'NftAllocatedItem', this.names)) &&
        (contract.payload as { admin: Party }).admin === this.admin
    );
  }
}

/** Maps the values in order, a group at a time. The first failure ends it: later groups are not started. */
async function mapInGroups<T, U>(values: T[], map: (value: T) => Promise<U>): Promise<U[]> {
  const results: U[] = [];
  for (let start = 0; start < values.length; start += CONCURRENT_READS) {
    results.push(...(await Promise.all(values.slice(start, start + CONCURRENT_READS).map(map))));
  }
  return results;
}

/** Reads every item from the ledger for each answer. */
class LedgerInstruments implements InstrumentSource {
  private readonly scan: () => Promise<Map<string, Instrument>>;
  private running: Promise<unknown> = Promise.resolve();
  private next: Promise<Map<string, Instrument>> | undefined;

  constructor(scan: () => Promise<Map<string, Instrument>>) {
    this.scan = scan;
  }

  async get(id: string): Promise<Instrument | undefined> {
    return (await this.items()).get(id);
  }

  async list(query: InstrumentQuery): Promise<Instrument[]> {
    const { afterId, limit, collections, withheld } = query;
    return [...(await this.items()).values()]
      .filter(({ id }) => {
        const collectionId = parseNftInstrumentId(id)?.collectionId;
        return (
          collectionId !== undefined &&
          (afterId === undefined || id > afterId) &&
          isListedCollection(collections, withheld, collectionId)
        );
      })
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
      .slice(0, limit);
  }

  /**
   * One scan runs at a time. Requests that arrive while it runs share the one after it, not the running one: that one
   * may have read the ledger before their item was issued. So no answer is older than its request.
   */
  private items(): Promise<Map<string, Instrument>> {
    this.next ??= this.running.then(() => {
      this.next = undefined;
      const scan = this.scan();
      this.running = scan.catch(() => undefined);
      return scan;
    });
    return this.next;
  }
}

function isListedCollection(
  collections: 'all' | ReadonlySet<string>,
  withheld: ReadonlySet<string>,
  collectionId: string
): boolean {
  return (collections === 'all' || collections.has(collectionId)) && !withheld.has(collectionId);
}

/** The entry of an item: `held` when a holding of it is active, not when it is only offered. */
export function instrumentOf(item: NftItem, held: boolean, asOf: string): Instrument {
  const parsed = parseNftInstrumentId(item.instrumentId.id);
  const name = item.meta.values[NFT_NAME_KEY];
  const transferable = item.nft.mode === 'NftMode_Transferable';
  return {
    id: item.instrumentId.id,
    name: name !== undefined && name !== '' ? name : (parsed?.tokenId ?? item.instrumentId.id),
    symbol: parsed?.collectionId ?? '',
    totalSupply: held ? '1' : '0',
    totalSupplyAsOf: asOf,
    decimals: 0,
    supportedApis: { ...(transferable ? REGISTRY_SUPPORTED_APIS : SOULBOUND_SUPPORTED_APIS) },
    // The receiver may be an account with a provider or an id, such as one at a custodian (CIP-0112, section 5.2).
    ...(transferable && {
      accountInputFieldsToShow: ['provider', 'accountId'] as const satisfies string[],
      showAccountInputFields: true,
    }),
  };
}

function allocationInputs(allocation: NftAllocation): string[] {
  return [allocation, ...(allocation.furtherItems ?? [])]
    .flatMap((item) => [item.lockedHolding, item.allocatedItem])
    .filter((id): id is string => id != null);
}

function rulesContext(
  rules: ActiveContract<NftRules>,
  others: ActiveContract[],
  excludeDebugFields: boolean
): ChoiceContext {
  return {
    choiceContextData: { values: { [RULES_CONTEXT_KEY]: { tag: 'AV_ContractId', value: rules.contractId } } },
    disclosedContracts: dedupe([rules, ...others]).map((contract) => disclose(contract, excludeDebugFields)),
  };
}

export function disclose(contract: ActiveContract, excludeDebugFields: boolean): DisclosedContract {
  const disclosed: DisclosedContract = {
    templateId: contract.templateId,
    contractId: contract.contractId,
    createdEventBlob: contract.createdEventBlob,
    synchronizerId: contract.synchronizerId,
  };
  if (!excludeDebugFields) {
    disclosed.debugPackageName = contract.packageName;
    disclosed.debugPayload = contract.payload;
    disclosed.debugCreatedAt = contract.createdAt;
  }
  return disclosed;
}

function dedupe(contracts: ActiveContract[]): ActiveContract[] {
  const seen = new Set<string>();
  return contracts.filter((contract) => !seen.has(contract.contractId) && seen.add(contract.contractId) !== undefined);
}

function withOperators(all: ActiveContract<NftRules>[], operators: Party[]): ActiveContract<NftRules>[] {
  return all.filter((rules) => operatorsKey(rules.payload.operators) === operatorsKey(operators));
}

/** The one contract of a non-empty list. */
function onlyRules(matching: ActiveContract<NftRules>[]): ActiveContract<NftRules> {
  if (matching.length === 1) return matching[0] as ActiveContract<NftRules>;
  throw new RegistryError(409, 'several NftRules contracts match; configure the registry operators');
}

function expiryOf(preapproval: NftPreapproval): number {
  return preapproval.expiresAt == null ? Infinity : Date.parse(preapproval.expiresAt);
}

function operatorsKey(operators: Party[]): string {
  return JSON.stringify([...operators].sort());
}

/** The token standard's burn account, as the reference's `transferImpl` compares it: no owner, no provider, its id. */
function isBurnAccount(account: Account): boolean {
  return account.owner === null && account.provider === null && account.id === BURN_ACCOUNT_ID;
}

function sameAccount(a: Account, b: Account): boolean {
  return (a.owner ?? null) === (b.owner ?? null) && (a.provider ?? null) === (b.provider ?? null) && a.id === b.id;
}

// Request validation

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function choiceArguments(body: unknown): Record<string, unknown> {
  if (!isObject(body) || !isObject(body.choiceArguments)) {
    throw new RegistryError(400, 'choiceArguments: must be an object');
  }
  return body.choiceArguments;
}

function objectField(value: Record<string, unknown>, field: string, path: string): Record<string, unknown> {
  const result = value[field];
  if (!isObject(result)) throw new RegistryError(400, `${path}.${field}: must be an object`);
  return result;
}

function stringField(value: Record<string, unknown>, field: string, path: string): string {
  const result = value[field];
  if (typeof result !== 'string') throw new RegistryError(400, `${path}.${field}: must be a string`);
  return result;
}

function stringList(value: Record<string, unknown>, field: string, path: string): string[] {
  const result = value[field];
  if (!Array.isArray(result) || !result.every((entry) => typeof entry === 'string')) {
    throw new RegistryError(400, `${path}.${field}: must be a list of strings`);
  }
  return result;
}

/** What Daml's `partyFromText` accepts. */
const PARTY = /^[A-Za-z0-9:\-_ ]{1,255}$/;

/**
 * A V2 transfer names accounts. A V1 transfer names the owners, and the rest of an account in its metadata, which the
 * ledger reads as `accountFromMeta` of `splice-token-standard-utils` does; so does this.
 */
function accountOf(version: 'v1' | 'v2', transfer: Record<string, unknown>, field: 'sender' | 'receiver'): Account {
  const path = 'choiceArguments.transfer';
  if (version === 'v1') {
    const owner = stringField(transfer, field, path);
    const meta = objectField(objectField(transfer, 'meta', path), 'values', `${path}.meta`);
    const provider = meta[`cip-112/${field}.provider`];
    const id = meta[`cip-112/${field}.id`] ?? '';
    if ((provider !== undefined && typeof provider !== 'string') || typeof id !== 'string') {
      throw new RegistryError(400, `${path}.meta.values: must be a map of strings`);
    }
    return {
      owner: owner === NO_OWNER_V1 ? null : owner,
      provider: provider !== undefined && PARTY.test(provider) ? provider : null,
      id,
    };
  }
  const account = objectField(transfer, field, path);
  // The JSON encoding of an absent Optional is null or no field.
  const owner = account.owner ?? null;
  const provider = account.provider ?? null;
  const id = account.id;
  if (
    (owner !== null && typeof owner !== 'string') ||
    (provider !== null && typeof provider !== 'string') ||
    typeof id !== 'string'
  ) {
    throw new RegistryError(400, `${path}.${field}: must be an account (owner, provider, id)`);
  }
  return { owner, provider, id };
}
