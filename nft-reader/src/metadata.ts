// SPDX-License-Identifier: Apache-2.0

/**
 * The Canton NFT Profile's metadata keys and the checks `nftMetaProblems` (`NftProfileUtils-v01`) runs on a holding's
 * `meta`, plus reading an item's display data from them and writing conforming metadata.
 *
 * The profile is CIP-0133, so every key and instrument id carries the prefix {@link NFT_PROFILE_NAMESPACE} (`cip-133/`).
 */
import type { Metadata } from './types.ts';

/** The profile's namespace, `cip-133/`. */
export const NFT_PROFILE_NAMESPACE = 'cip-133/';

/** The prefix of a conforming instrument id: `cip-133/id:nft/`. */
export const NFT_ID_NAMESPACE = `${NFT_PROFILE_NAMESPACE}id:nft/`;

/** The profile's `cip-133/nft-*` metadata keys (section 7), by field. */
export const NFT_META_KEYS = {
  /** Required. Display name of the item. */
  name: `${NFT_PROFILE_NAMESPACE}nft-name`,
  /** Optional. Short description. */
  description: `${NFT_PROFILE_NAMESPACE}nft-description`,
  /** Recommended. URI of a rendering. */
  image: `${NFT_PROFILE_NAMESPACE}nft-image`,
  /** Recommended. URI of a metadata document (ERC-721 metadata JSON schema recommended). */
  uri: `${NFT_PROFILE_NAMESPACE}nft-uri`,
  /** Optional. `<algorithm>:<hex>`, such as `sha256:<64 hex digits>`. */
  contentHash: `${NFT_PROFILE_NAMESPACE}nft-content-hash`,
  /** Optional. Opaque reference to access-controlled off-ledger content. */
  confidentialityRef: `${NFT_PROFILE_NAMESPACE}nft-confidentiality-ref`,
  /** Optional. Display name of the collection. Group items by registry and collection id, never by this name. */
  collectionName: `${NFT_PROFILE_NAMESPACE}nft-collection-name`,
  /** Optional. URI of a metadata document for the collection (ERC-7572 schema recommended). */
  collectionUri: `${NFT_PROFILE_NAMESPACE}nft-collection-uri`,
  /** Optional. When the item stops being valid, `YYYY-MM-DDThh:mm:ssZ`. Check it with {@link nftValidity}. */
  expiresAt: `${NFT_PROFILE_NAMESPACE}nft-expires-at`,
  /** Optional, with `royaltyRecipient`. Advisory royalty on a resale, in basis points of the price, 1 to 10000. */
  royaltyBps: `${NFT_PROFILE_NAMESPACE}nft-royalty-bps`,
  /** Optional, with `royaltyBps`. Party id the royalty is meant for. */
  royaltyRecipient: `${NFT_PROFILE_NAMESPACE}nft-royalty-recipient`,
  /** Optional. `true` if the registry never changes the item's `meta` again. */
  contentFinal: `${NFT_PROFILE_NAMESPACE}nft-content-final`,
} as const;

/** The keys that describe an offered item in the `meta` of a transfer instruction's view. An item does not carry them. */
export const NFT_OFFER_KEYS = {
  mode: `${NFT_PROFILE_NAMESPACE}nft-mode`,
  revocable: `${NFT_PROFILE_NAMESPACE}nft-revocable`,
} as const;

/** A field of {@link NFT_META_KEYS}. */
export type NftContentField = keyof typeof NFT_META_KEYS;

/** The display data an item's `meta` carries under the profile's keys. Absent fields were not set. */
export type NftContent = Readonly<Partial<Record<NftContentField, string>>>;

const CONTENT_FIELDS = Object.keys(NFT_META_KEYS) as NftContentField[];
const DEFINED_KEYS = new Set<string>(Object.values(NFT_META_KEYS));

function hasOwn(values: Readonly<Record<string, string>>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(values, key);
}

function isContentHash(value: string): boolean {
  const separator = value.indexOf(':');
  if (separator < 0) return false;
  const algorithm = value.slice(0, separator);
  const hex = value.slice(separator + 1);
  if (algorithm === '' || hex === '') return false;
  if (!/^[a-z0-9-]+$/.test(algorithm) || !/^[0-9a-fA-F]+$/.test(hex)) {
    return false;
  }
  return algorithm !== 'sha256' || hex.length === 64;
}

/** The time in a `cip-133/nft-expires-at` value, or undefined if it is not a real time in the profile's one format. */
function parseExpiresAt(value: string): Date | undefined {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(value) || value.startsWith('0000')) return undefined;
  const time = new Date(value);
  // An impossible date or hour, such as 02-30 or 24:00:00, is invalid or reads back as another time.
  if (Number.isNaN(time.getTime()) || time.toISOString() !== value.replace('Z', '.000Z')) return undefined;
  return time;
}

function isRoyaltyBps(value: string): boolean {
  return /^[1-9]\d{0,4}$/.test(value) && Number(value) <= 10_000;
}

/** Whether Daml's `partyFromText` accepts the text. */
function isPartyId(value: string): boolean {
  return /^[A-Za-z0-9:_\- ]{1,255}$/.test(value);
}

/**
 * The problems `nftMetaProblems` (`NftProfileUtils-v01`) finds in a holding's `meta`: the name is required, every value
 * is text, the defined keys other than the description are non-empty, and the content hash, the expiry, the royalty and
 * the final mark are well formed. Other keys are accepted, also `cip-133/nft-*` keys that this version does not know,
 * except the two that describe an offer. Empty when it conforms.
 */
export function nftMetaProblems(meta: { values: Readonly<Record<string, string>> }): string[] {
  const { values } = meta;
  const problems: string[] = [];
  const entries = Object.entries(values);
  if (!hasOwn(values, NFT_META_KEYS.name)) {
    problems.push(`meta: ${NFT_META_KEYS.name} is required`);
  }
  for (const [key, value] of entries as [string, unknown][]) {
    if (typeof value !== 'string') problems.push(`meta: ${key} must be text`);
  }
  for (const [key, value] of entries) {
    if (DEFINED_KEYS.has(key) && key !== NFT_META_KEYS.description && value === '') {
      problems.push(`meta: ${key} must be non-empty`);
    }
  }
  const read = (key: string): unknown => (hasOwn(values, key) ? values[key] : undefined);
  const hash = read(NFT_META_KEYS.contentHash);
  if (typeof hash === 'string' && !isContentHash(hash)) {
    problems.push(`meta: ${NFT_META_KEYS.contentHash} must be <algorithm>:<hex>, such as sha256:<64 hex digits>`);
  }
  const expiresAt = read(NFT_META_KEYS.expiresAt);
  if (typeof expiresAt === 'string' && parseExpiresAt(expiresAt) === undefined) {
    problems.push(`meta: ${NFT_META_KEYS.expiresAt} must be a UTC time, such as 2027-01-31T23:59:59Z`);
  }
  const bps = read(NFT_META_KEYS.royaltyBps);
  const recipient = read(NFT_META_KEYS.royaltyRecipient);
  if ((bps === undefined) !== (recipient === undefined)) {
    problems.push(`meta: ${NFT_META_KEYS.royaltyBps} and ${NFT_META_KEYS.royaltyRecipient} must be set together`);
  }
  if (typeof bps === 'string' && !isRoyaltyBps(bps)) {
    problems.push(`meta: ${NFT_META_KEYS.royaltyBps} must be a whole number from 1 to 10000`);
  }
  if (typeof recipient === 'string' && !isPartyId(recipient)) {
    problems.push(`meta: ${NFT_META_KEYS.royaltyRecipient} must be a party id`);
  }
  const final = read(NFT_META_KEYS.contentFinal);
  if (typeof final === 'string' && final !== 'true') {
    problems.push(`meta: ${NFT_META_KEYS.contentFinal} must be true, or left out`);
  }
  for (const key of [NFT_OFFER_KEYS.mode, NFT_OFFER_KEYS.revocable]) {
    if (hasOwn(values, key)) problems.push(`meta: ${key} describes an offer and is not set on an item`);
  }
  return problems;
}

/**
 * The display data among an item's `meta` values: each defined `cip-133/nft-*` key that is set and non-empty, by field.
 * Other keys are ignored. The values are the registry's text, unchecked: an image or document URI may be anything, so
 * check its scheme before loading it. There are two exceptions. Both royalty fields are left out unless both are well
 * formed, and `contentFinal` is left out unless it is `true`. `expiresAt` is kept as written, also if it is empty, so
 * that a value that cannot be read is not taken for no expiry.
 */
export function readNftContent(values: Readonly<Record<string, string>>): NftContent {
  const content: Partial<Record<NftContentField, string>> = {};
  for (const field of CONTENT_FIELDS) {
    const key = NFT_META_KEYS[field];
    const value = hasOwn(values, key) ? values[key] : undefined;
    if (typeof value === 'string' && (value !== '' || field === 'expiresAt')) content[field] = value;
  }
  const { royaltyBps = '', royaltyRecipient = '' } = content;
  if (!isRoyaltyBps(royaltyBps) || !isPartyId(royaltyRecipient)) {
    delete content.royaltyBps;
    delete content.royaltyRecipient;
  }
  if (content.contentFinal !== 'true') delete content.contentFinal;
  return content;
}

/** What an offer says of its item, beside the display data. A field is left out if the offer does not say. */
export interface NftOfferTerms {
  soulbound?: boolean;
  revocable?: boolean;
}

/**
 * Whether an offered item is soulbound and whether the registry can take it back, from the `meta` of the transfer
 * instruction's view (not of its `transfer`, which is the sender's text). They are the offering contract's statements:
 * check that contract's template and signatories before relying on them. For an item that exists, read its `Nft` view.
 */
export function readNftOfferTerms(values: Readonly<Record<string, string>>): NftOfferTerms {
  const mode = hasOwn(values, NFT_OFFER_KEYS.mode) ? values[NFT_OFFER_KEYS.mode] : undefined;
  const revocable = hasOwn(values, NFT_OFFER_KEYS.revocable) ? values[NFT_OFFER_KEYS.revocable] : undefined;
  return {
    ...((mode === 'soulbound' || mode === 'transferable') && { soulbound: mode === 'soulbound' }),
    ...((revocable === 'true' || revocable === 'false') && { revocable: revocable === 'true' }),
  };
}

/** What {@link nftValidity} finds. */
export type NftValidity =
  | { readonly status: 'no-expiry' }
  | { readonly status: 'valid' | 'expired'; readonly expiresAt: Date }
  | { readonly status: 'unreadable' };

/**
 * Whether the item with these `meta` values is past its `cip-133/nft-expires-at` at `now`. The ledger does nothing when
 * an item expires, so an app that relies on the item, such as a ticket gate, calls this and accepts only `valid` and,
 * if it needs no end date, `no-expiry`. Never accept `unreadable`.
 */
export function nftValidity(values: Readonly<Record<string, string>>, now: Date): NftValidity {
  if (!hasOwn(values, NFT_META_KEYS.expiresAt)) return { status: 'no-expiry' };
  const value: unknown = values[NFT_META_KEYS.expiresAt];
  const expiresAt = typeof value === 'string' ? parseExpiresAt(value) : undefined;
  if (expiresAt === undefined || Number.isNaN(now.getTime())) return { status: 'unreadable' };
  return { status: now.getTime() < expiresAt.getTime() ? 'valid' : 'expired', expiresAt };
}

/**
 * The `meta` an issuer writes for `content` (only the fields set) and `extraValues`, the issuer's own keys under its
 * own prefix, such as `example.com/seats`. Every key starting with `cip-133/` is refused in `extraValues`. The whole
 * map is checked against the profile. A `TypeError` names every problem (a missing name, an empty value, a value that
 * is not text, a malformed content hash, a refused key) when it does not conform.
 */
export function renderNftMetadata(content: NftContent, extraValues: Readonly<Record<string, string>> = {}): Metadata {
  const values: Record<string, string> = {};
  for (const field of CONTENT_FIELDS) {
    const value = content[field];
    if (value !== undefined) values[NFT_META_KEYS[field]] = value;
  }
  const problems: string[] = [];
  for (const [key, value] of Object.entries(extraValues)) {
    if (key.startsWith(NFT_PROFILE_NAMESPACE)) {
      problems.push(`extraValues: ${key} is under ${NFT_PROFILE_NAMESPACE}; use your own prefix`);
    } else if (typeof value !== 'string') {
      problems.push(`extraValues: ${key} must be text`);
    } else {
      // Defined, not assigned, so a key such as `__proto__` stays data.
      Object.defineProperty(values, key, {
        value,
        enumerable: true,
        configurable: true,
        writable: true,
      });
    }
  }
  problems.push(...nftMetaProblems({ values }));
  if (problems.length > 0) throw new TypeError(problems.join('; '));
  return { values };
}
