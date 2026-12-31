// SPDX-License-Identifier: Apache-2.0

/**
 * The parts of the NftProfileReference-v01 package that the registry server reads, as the Ledger JSON API v2 encodes
 * them (verbose records: a `Decimal` is a string, a `Map` is a list of pairs). An `Optional` that is `None` is `null`
 * or is left out: the API leaves out the `None` fields at the end of a record. Read every `X | null` field below as if
 * it could also be `undefined` (compare with `== null`), and ignore fields this file does not name. Keep this file in
 * step with `NftProfileReference/daml/Nft/Profile/Reference.daml` and `NftProfileUtils/daml/Nft/Profile/Utils.daml`.
 */

/** The package name the server's template filters use (package-name references, so any vetted version matches). */
export const REFERENCE_PACKAGE_NAME = 'NftProfileReference-v01';

/**
 * The oldest version of `REFERENCE_PACKAGE_NAME` this code works with: 0.1.0 is the first with `NftPreapproval` and the
 * `preapprovalCid` of `NftRules_OfferMint`. Raise it when this file starts depending on a newer version.
 */
export const REFERENCE_PACKAGE_MIN_VERSION = '0.1.0';

/** The package of the profile's `Nft` interface (`Nft_PublicFetch`), which a verifier exercises. */
export const NFT_INTERFACE_PACKAGE_NAME = 'fairmint-placeholder-splice-api-token-non-fungible-v1';

/**
 * The version of `NFT_INTERFACE_PACKAGE_NAME` that `REFERENCE_PACKAGE_NAME` implements: the one its `daml.yaml`
 * data-depends on. A Daml interface is identified by its package id and cannot be upgraded, so the reference templates
 * implement the `Nft` interface of exactly this version, and an `Nft_PublicFetch` through any other version fails.
 * Change it with the reference package's data-dependency.
 */
export const NFT_INTERFACE_VERSION = '0.0.1';

/**
 * The package id of that version: the build `REFERENCE_PACKAGE_NAME` embeds, and its entry in `released-packages.json`.
 * Another build of the same version is another package, whose interface the reference templates do not implement.
 */
export const NFT_INTERFACE_PACKAGE_ID = 'd5b22f5f1ff8f54e88068f7799205dc6078bff7b55123e6b13ce9a6e18af75a9';

/**
 * The package of the token standard's V2 `TransferInstruction` and `TransferFactory` interfaces, which an evidence
 * run's wallets exercise (`TransferInstruction_Accept`, `TransferFactory_Transfer`).
 */
export const TRANSFER_INSTRUCTION_V2_PACKAGE_NAME = 'splice-api-token-transfer-instruction-v2';

/**
 * The version of `TRANSFER_INSTRUCTION_V2_PACKAGE_NAME` that `REFERENCE_PACKAGE_NAME` implements: the one its
 * `daml.yaml` data-depends on. As with `NFT_INTERFACE_VERSION`, an interface cannot be upgraded, so the reference
 * templates implement the interfaces of exactly this version, and a choice exercised through any other version fails.
 * Change it with the reference package's data-dependency.
 */
export const TRANSFER_INSTRUCTION_V2_VERSION = '1.0.0';

/** The package id of that version: the build `splice-dars.json` pins and `REFERENCE_PACKAGE_NAME` embeds. */
export const TRANSFER_INSTRUCTION_V2_PACKAGE_ID = '29317e3b7b165d2bbf16721bcca0ec4869e53eddb2738bddf790d61af28e0099';

const REFERENCE_MODULE = 'Nft.Profile.Reference';

/** The templates the server reads, by entity name. */
export type ReferenceTemplate =
  | 'NftRules'
  | 'NftHolding'
  | 'NftTransferInstruction'
  | 'NftPreapproval'
  | 'NftAllocation'
  | 'NftAllocatedItem'
  | 'NftRevokedLock';

/** The Daml package and module that hold the templates. A renamed copy of the reference package has its own. */
export interface TemplateNames {
  packageName: string;
  moduleName: string;
}

export const REFERENCE_NAMES: TemplateNames = { packageName: REFERENCE_PACKAGE_NAME, moduleName: REFERENCE_MODULE };

/** A package-name template reference, which the Ledger JSON API accepts in filters. */
export function templateRef(entity: ReferenceTemplate, names: TemplateNames = REFERENCE_NAMES): string {
  return `#${names.packageName}:${names.moduleName}:${entity}`;
}

/** Whether a created event's template is the given template of the reference package, or of the named copy of it. */
export function isReferenceTemplate(
  event: { templateId: string; packageName: string },
  entity: ReferenceTemplate,
  names: TemplateNames = REFERENCE_NAMES
): boolean {
  return event.packageName === names.packageName && event.templateId.endsWith(`:${names.moduleName}:${entity}`);
}

/** `rulesContextKey`: the registry's `NftRules`, which the transfer-instruction and allocation choices read. */
export const RULES_CONTEXT_KEY = 'nft-profile-reference/rules';

/** `preapprovalContextKey`: the receiver's `NftPreapproval`, which the transfer factory uses to complete a transfer. */
export const PREAPPROVAL_CONTEXT_KEY = 'nft-profile-reference/preapproval';

/**
 * `settlementBatchContextKey`. Only `SettlementFactory_SettleBatch` builds it, on the ledger, so the server never
 * serves it: an `Allocation_Settle` without it is refused.
 */
export const SETTLEMENT_BATCH_CONTEXT_KEY = 'nft-profile-reference/settlement-batch';

/** `profileNamespace`: CIP-0133's number, written as CIP-0112 writes `cip-112/`. Change it with `NftProfileUtils`. */
export const PROFILE_NAMESPACE = 'cip-133/';

/** `nftIdNamespace`. */
export const NFT_ID_NAMESPACE = `${PROFILE_NAMESPACE}id:nft/`;

/** `nftNameKey`. */
export const NFT_NAME_KEY = `${PROFILE_NAMESPACE}nft-name`;

/**
 * The assertion `transferImpl` makes in `Nft/Profile/Reference.daml` when an item that is not transferable is sent to a
 * regular account. The registry refuses the same transfer with this text, and the evidence runner requires it in the
 * ledger's refusal. Change it with `Reference.daml`.
 */
export const SOULBOUND_TRANSFER_REFUSAL = 'mode: a soulbound item cannot be transferred or allocated, only burned';

/** The id of the token standard's burn account (`burnAccount` in `splice-token-standard-utils`): no owner, no provider. */
export const BURN_ACCOUNT_ID = 'cip-112/burn';

/** The party V1 names as the owner of an account without one (`specialAccountOwnerStubV1`, same package). */
export const NO_OWNER_V1 = 'cip-112_no-owner::1220000000000000000000000000000000000000000000000000000000000000abcd';

export type Party = string;

export interface Account {
  owner: Party | null;
  provider: Party | null;
  id: string;
}

export interface InstrumentId {
  admin: Party;
  id: string;
}

export interface Metadata {
  values: Record<string, string>;
}

export interface Lock {
  holders: Party[];
  expiresAt: string | null;
  expiresAfter: unknown;
  context: string | null;
}

export interface HoldingView {
  account: Account;
  instrumentId: InstrumentId;
  amount: string;
  lock: Lock | null;
  meta: Metadata;
}

export type NftMode = 'NftMode_Transferable' | 'NftMode_Soulbound';

export interface NftView {
  mode: NftMode;
  uniqueness: 'NftUniqueness_Enforced' | 'NftUniqueness_Policy' | null;
  revocable: boolean | null;
  supersedes: InstrumentId | null;
}

export interface NftItem {
  instrumentId: InstrumentId;
  meta: Metadata;
  nft: NftView;
}

export interface NftRules {
  admin: Party;
  operators: Party[];
  burnsAccepted: boolean;
  collections: [string, unknown][];
}

export interface NftHolding {
  admin: Party;
  operators: Party[];
  holding: HoldingView;
  nft: NftView;
}

export interface Transfer {
  sender: Account;
  receiver: Account;
  amount: string;
  instrumentId: InstrumentId;
  requestedAt: string;
  executeBefore: string;
  inputHoldingCids: string[];
  meta: Metadata;
}

export interface NftTransferInstruction {
  admin: Party;
  operators: Party[];
  transfer: Transfer;
  mintItem: NftItem | null;
}

/** A receiver's consent in advance; `null` lists cover everything. Versions before 0.1.0 have no such template. */
export interface NftPreapproval {
  admin: Party;
  account: Account;
  operators: Party[] | null;
  collectionIds: string[] | null;
  coversTransfers: boolean;
  expiresAt: string | null;
}

/** The part of `AllocationV2.TransferLegSide` the server reads. */
export interface TransferLegSide {
  instrumentId: string;
}

export interface NftAllocation {
  admin: Party;
  operators: Party[];
  allocation: { transferLegSides: TransferLegSide[] };
  lockedHolding: string | null;
  allocatedItem: string | null;
  /** The items after the first; allocations made before 0.2.0 have none. */
  furtherItems?: { lockedHolding: string; allocatedItem: string }[] | null;
}

/** The JSON API encoding of a `ChoiceContext` (`extraArgs.context`): `AnyValue` is a variant. */
export interface ChoiceContextData {
  values: Record<string, { tag: 'AV_ContractId'; value: string }>;
}

/** `cip-133/id:nft/<collectionId>/<tokenId>`, split as `parseNftInstrumentIdText` splits it. */
export function parseNftInstrumentId(id: string): { collectionId: string; tokenId: string } | undefined {
  if (!id.startsWith(NFT_ID_NAMESPACE)) return undefined;
  const rest = id.slice(NFT_ID_NAMESPACE.length);
  const slash = rest.indexOf('/');
  if (slash <= 0) return undefined;
  const collectionId = rest.slice(0, slash);
  const tokenId = rest.slice(slash + 1);
  if (tokenId === '') return undefined;
  return { collectionId, tokenId };
}

/** The parties of an account: its owner (or the admin for a special account) and its provider, if another party. */
export function accountParties(admin: Party, account: Account): Party[] {
  const principal = account.owner ?? admin;
  return account.provider != null && account.provider !== principal ? [principal, account.provider] : [principal];
}
