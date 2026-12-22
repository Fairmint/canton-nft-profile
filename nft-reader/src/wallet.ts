// SPDX-License-Identifier: Apache-2.0

/**
 * Reading Canton NFT Profile items and credentials from holdings.
 *
 * The readers take structural types. Build a holding from a created event of the Ledger JSON API with
 * `readHoldingEvent`, or pass the holding object of a wallet library that keeps the raw interface views in
 * `interfaceViews`. Such a library must itself check that the registry signed the contract: the views are the
 * contract's own claims.
 */
import { CREDENTIAL_INTERFACE_ID, NFT_INTERFACE_ID, qualifiedName } from './interfaces.ts';
import { parseNftInstrumentId, type NftInstrumentIdParts } from './instrumentId.ts';
import { NFT_ID_NAMESPACE, nftMetaProblems, readNftContent, type NftContent } from './metadata.ts';
import type { CredentialView, InstrumentId, NftView } from './types.ts';
import { readCredentialView, readNftView } from './views.ts';

/**
 * A contract's raw interface views, keyed by interface id: in package-id form, as the ledger reports it, or in
 * package-name form.
 */
export interface WithInterfaceViews {
  readonly contractId: string;
  readonly interfaceViews?: Readonly<Record<string, unknown>> | undefined;
}

/** What {@link readItem} needs of a token-standard holding. */
export interface NftProfileHolding extends WithInterfaceViews {
  readonly instrumentId: Readonly<InstrumentId>;
  /** The owner of the holding's account; `null` for an account of the registry's own. */
  readonly owner: string | null;
  /** The provider of the holding's account, if it has one. */
  readonly provider?: string | null | undefined;
  /** A decimal number as text. */
  readonly amount: string;
  readonly locked: boolean;
  /** The holding view's `meta` values. */
  readonly meta?: Readonly<Record<string, string>> | undefined;
  /** The contract's signatories, when the holding carries them. */
  readonly signatories?: readonly string[] | undefined;
}

/**
 * The raw view of `interfaceId` among `item.interfaceViews`: the entry under exactly that key, else the one entry whose
 * key names the same `Module:Entity` (the ledger reports package-id form). Undefined when there is none or more than
 * one. It returns the view undecoded, so it cannot tell "none" from "more than one"; {@link readNftViewOf} does for the
 * `Nft` view.
 */
export function interfaceViewOf(item: WithInterfaceViews, interfaceId: string): unknown {
  const views = item.interfaceViews;
  if (views === undefined || views === null) return undefined;
  if (Object.prototype.hasOwnProperty.call(views, interfaceId)) {
    return views[interfaceId];
  }
  const name = qualifiedName(interfaceId);
  const keys = Object.keys(views).filter((key) => qualifiedName(key) === name);
  return keys.length === 1 ? views[keys[0] as string] : undefined;
}

/**
 * What reading an interface view gives:
 *
 * - `absent`: the item carries no view of the interface.
 * - `unreadable`: it carries at least one, but one does not decode or two decode to different values.
 * - `view`: it carries one or more, and all decode to `view`.
 */
export type ViewReading<View> =
  { readonly status: 'absent' } | { readonly status: 'unreadable' } | { readonly status: 'view'; readonly view: View };

/** Whether two decoded views (plain JSON values) are equal, ignoring key order. */
function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (
    typeof a !== 'object' ||
    typeof b !== 'object' ||
    a === null ||
    b === null ||
    Array.isArray(a) !== Array.isArray(b)
  ) {
    return false;
  }
  const left = Object.entries(a);
  const right = new Map<string, unknown>(Object.entries(b));
  return left.length === right.size && left.every(([key, value]) => right.has(key) && sameValue(value, right.get(key)));
}

/**
 * Decodes every view of `interfaceId` the item carries, under any key naming the same `Module:Entity`. Two packages can
 * define an interface of the same name, so one item can carry several.
 */
export function readViewsOf<View>(
  item: WithInterfaceViews,
  interfaceId: string,
  read: (value: unknown) => View | undefined
): ViewReading<View> {
  const name = qualifiedName(interfaceId);
  const views = Object.entries(item.interfaceViews ?? {})
    .filter(([key]) => qualifiedName(key) === name)
    .map(([, value]) => read(value));
  if (views.length === 0) return { status: 'absent' };
  const [first, ...others] = views;
  return first !== undefined && others.every((other) => sameValue(first, other))
    ? { status: 'view', view: first }
    : { status: 'unreadable' };
}

/**
 * The item's `Nft` view, telling an item without one (`absent`, an ordinary token) from one whose view cannot be relied
 * on (`unreadable`).
 */
export function readNftViewOf(item: WithInterfaceViews): ViewReading<NftView> {
  return readViewsOf(item, NFT_INTERFACE_ID, readNftView);
}

/** The item's `Nft` view, or undefined when it is absent or unreadable (see {@link readNftViewOf}). */
export function nftViewOf(item: WithInterfaceViews): NftView | undefined {
  const reading = readNftViewOf(item);
  return reading.status === 'view' ? reading.view : undefined;
}

/**
 * The item's `Credential` view as it reports it, or undefined: none, malformed, or several that decode to different
 * values.
 */
export function credentialViewOf(item: WithInterfaceViews): CredentialView | undefined {
  const reading = readViewsOf(item, CREDENTIAL_INTERFACE_ID, readCredentialView);
  return reading.status === 'view' ? reading.view : undefined;
}

/**
 * The holding's `Credential` view when it is consistent with the holding: its `admin` is the holding's registry
 * (`instrumentId.admin`), its `holder` the holding's owner, and its `issuer` signed the contract. A view names any
 * issuer it likes, so the issuer must be among the holding's signatories; when the holding does not carry them, nothing
 * shows that a third party signed, so only the registry admin is accepted as issuer. Undefined otherwise.
 */
export function holdingCredentialOf(
  holding: Pick<NftProfileHolding, 'contractId' | 'interfaceViews' | 'instrumentId' | 'owner' | 'signatories'>
): CredentialView | undefined {
  const view = credentialViewOf(holding);
  if (
    view === undefined ||
    view.admin !== holding.instrumentId.admin ||
    view.holder !== holding.owner ||
    !issuerSigned(holding, view.issuer)
  ) {
    return undefined;
  }
  return view;
}

/** Whether `issuer` signed the holding: among its signatories when it carries them, else only its registry admin. */
function issuerSigned(holding: Pick<NftProfileHolding, 'instrumentId' | 'signatories'>, issuer: string): boolean {
  return holding.signatories === undefined
    ? issuer === holding.instrumentId.admin
    : holding.signatories.includes(issuer);
}

/**
 * Whether the item reports itself soulbound: the holder can never move it. False when its `Nft` view is absent or
 * unreadable, so use {@link canOfferTransfer} to decide whether to offer a transfer.
 */
export function isSoulbound(item: WithInterfaceViews): boolean {
  return nftViewOf(item)?.mode === 'NftMode_Soulbound';
}

/** The display data under the profile's keys among a holding's `meta`. */
export function nftContentOf(holding: { readonly meta?: Readonly<Record<string, string>> | undefined }): NftContent {
  return readNftContent(holding.meta ?? {});
}

/** A Canton NFT Profile item read from a holding. */
export interface NftItem {
  readonly contractId: string;
  readonly instrumentId: Readonly<InstrumentId>;
  readonly owner: string;
  /**
   * The provider (custodian) of the owner's account, or `null`. With one, a transfer needs its authority too. Absent if
   * the holding that was read does not say.
   */
  readonly provider?: string | null;
  readonly locked: boolean;
  readonly nft: NftView;
  /** The display data under the profile's `cip-133/nft-*` keys. */
  readonly content: NftContent;
  readonly idParts: NftInstrumentIdParts;
  readonly soulbound: boolean;
  /**
   * Whether the item can be transferred now: it is neither soulbound nor locked. If it has a `provider`, the owner
   * alone cannot do it.
   */
  readonly transferable: boolean;
  /**
   * What the registry wrote against the profile that does not stop a wallet from showing the item, such as a missing
   * name. Empty for a conforming item.
   */
  readonly problems: readonly string[];
  /** Its `Credential` view, when it has one consistent with the holding (see {@link holdingCredentialOf}). */
  readonly credential?: CredentialView;
}

/**
 * What a holding is:
 *
 * - `token`: an ordinary token. It has no `Nft` view, and its id is not one of the profile's.
 * - `item`: an item of the profile.
 * - `invalid`: it claims to be an item, by its id or an `Nft` view, but cannot be relied on as one. Offer no transfer.
 *   `problems` says why: the `Nft` view is missing or unreadable, the amount is not 1, it has no owner, or its id does
 *   not have the profile's form.
 */
export type ItemReading =
  | { readonly status: 'token' }
  | { readonly status: 'item'; readonly item: NftItem }
  | { readonly status: 'invalid'; readonly problems: readonly string[] };

/**
 * Says whether a holding is an ordinary token or an item, and reads the item.
 *
 * The ledger returns only the views that the query asked for. If the query leaves out the `Nft` view, an item whose id
 * has the profile's prefix is `invalid`, not a `token`, because it may be soulbound.
 */
export function readItem(holding: NftProfileHolding): ItemReading {
  const { instrumentId, owner } = holding;
  const reading = readNftViewOf(holding);
  if (reading.status === 'absent' && !instrumentId.id.startsWith(NFT_ID_NAMESPACE)) return { status: 'token' };
  const idParts = parseNftInstrumentId(instrumentId.id);
  if (reading.status !== 'view' || !isOne(holding.amount) || owner === null || idParts === null) {
    return {
      status: 'invalid',
      problems: [
        ...(reading.status === 'absent' ? ['Nft view: missing; the query must ask for it'] : []),
        ...(reading.status === 'unreadable' ? ['Nft view: unreadable'] : []),
        ...(isOne(holding.amount) ? [] : ['amount: must be 1.0']),
        ...(owner === null ? ['account.owner: must be set'] : []),
        ...(idParts === null
          ? [`instrumentId.id: must have the form ${NFT_ID_NAMESPACE}<collectionId>/<tokenId>`]
          : []),
      ],
    };
  }
  const nft = reading.view;
  const soulbound = nft.mode === 'NftMode_Soulbound';
  const credential = holdingCredentialOf(holding);
  const supersedesItself =
    nft.supersedes !== null && nft.supersedes.admin === instrumentId.admin && nft.supersedes.id === instrumentId.id;
  return {
    status: 'item',
    item: {
      contractId: holding.contractId,
      instrumentId,
      owner,
      ...(holding.provider !== undefined && { provider: holding.provider }),
      locked: holding.locked,
      nft,
      content: nftContentOf(holding),
      idParts,
      soulbound,
      transferable: !soulbound && !holding.locked,
      problems: [
        ...nftMetaProblems({ values: holding.meta ?? {} }),
        ...(supersedesItself ? ['supersedes: an item cannot supersede itself'] : []),
      ],
      ...(credential !== undefined && { credential }),
    },
  };
}

/** Whether a decimal number as text is exactly 1. */
function isOne(amount: string): boolean {
  return /^1(?:\.0*)?$/.test(amount);
}

/**
 * Whether a wallet may offer the holding for transfer: an ordinary token or an item that is neither locked nor
 * soulbound. False for an `invalid` holding (see {@link readItem}). It does not consider the account's provider, whose
 * authority a transfer needs as well.
 */
export function canOfferTransfer(holding: NftProfileHolding): boolean {
  if (holding.locked) return false;
  const reading = readItem(holding);
  return reading.status === 'token' || (reading.status === 'item' && reading.item.transferable);
}
