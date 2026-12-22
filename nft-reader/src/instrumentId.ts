// SPDX-License-Identifier: Apache-2.0

/** The profile's instrument ids, `cip-133/id:nft/<collectionId>/<tokenId>`. */
import { NFT_ID_NAMESPACE } from './metadata.ts';

/** A profile instrument id split into its collection and token ids. */
export interface NftInstrumentIdParts {
  readonly collectionId: string;
  readonly tokenId: string;
}

/**
 * `cip-133/id:nft/<collectionId>/<tokenId>`. Throws a `TypeError` on an empty id or a collection id with `/` (the split
 * would then be ambiguous); a token id may contain `/`.
 */
export function nftInstrumentIdText(collectionId: string, tokenId: string): string {
  if (collectionId === '' || collectionId.includes('/')) {
    throw new TypeError('collectionId must be non-empty and must not contain "/"');
  }
  if (tokenId === '') throw new TypeError('tokenId must be non-empty');
  return `${NFT_ID_NAMESPACE}${collectionId}/${tokenId}`;
}

/**
 * The collection and token ids of a conforming instrument id (split at the first `/` after the prefix: a collection id
 * has none, a token id may), or `null` when the id is not of the profile's form.
 */
export function parseNftInstrumentId(id: string): NftInstrumentIdParts | null {
  if (!id.startsWith(NFT_ID_NAMESPACE)) return null;
  const rest = id.slice(NFT_ID_NAMESPACE.length);
  const separator = rest.indexOf('/');
  if (separator <= 0 || separator === rest.length - 1) return null;
  return {
    collectionId: rest.slice(0, separator),
    tokenId: rest.slice(separator + 1),
  };
}
