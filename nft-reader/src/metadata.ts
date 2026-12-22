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

/**
 * The problems `nftMetaProblems` (`NftProfileUtils-v01`) finds in a holding's `meta`: the name is required, every value
 * is text, the defined keys other than the description are non-empty, the content hash is well formed, and no undefined
 * `cip-133/nft-*` key is written (reserved for later versions). Keys under other prefixes are not checked. Empty when
 * it conforms.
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
  for (const [key] of entries) {
    if (key.startsWith(`${NFT_PROFILE_NAMESPACE}nft-`) && !DEFINED_KEYS.has(key)) {
      problems.push(`meta: ${key} is reserved for later versions of the profile`);
    }
  }
  const hash: unknown = hasOwn(values, NFT_META_KEYS.contentHash) ? values[NFT_META_KEYS.contentHash] : undefined;
  if (typeof hash === 'string' && !isContentHash(hash)) {
    problems.push(`meta: ${NFT_META_KEYS.contentHash} must be <algorithm>:<hex>, such as sha256:<64 hex digits>`);
  }
  return problems;
}

/**
 * The display data among an item's `meta` values: each defined `cip-133/nft-*` key that is set and non-empty, by field.
 * Other keys are ignored. The values are the registry's text, unchecked: an image or document URI may be anything, so
 * check its scheme before loading it.
 */
export function readNftContent(values: Readonly<Record<string, string>>): NftContent {
  const content: Partial<Record<NftContentField, string>> = {};
  for (const field of CONTENT_FIELDS) {
    const key = NFT_META_KEYS[field];
    const value = hasOwn(values, key) ? values[key] : undefined;
    if (typeof value === 'string' && value !== '') content[field] = value;
  }
  return content;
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
