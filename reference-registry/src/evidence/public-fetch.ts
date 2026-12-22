// SPDX-License-Identifier: Apache-2.0

/**
 * `publicFetchProblems` of `NftProfileUtils/daml/Nft/Profile/Utils.daml`, in TypeScript, over the `Nft_PublicFetch`
 * result as the Ledger JSON API encodes it. A verifier off the ledger runs this on the result the ledger returned. Keep
 * it in step with the Daml function (and with `nftHoldingProblems`, `parseNftInstrumentIdText`, `collectionIdProblems`
 * and `nftMetaProblems`): the problem texts are the same.
 */

import {
  NFT_ID_NAMESPACE,
  NFT_NAME_KEY,
  PROFILE_NAMESPACE,
  type HoldingView,
  type NftView,
  type Party,
} from '../daml.ts';

/** `Nft_PublicFetchResult`. */
export interface PublicFetchResult {
  holdingView: HoldingView;
  nftView: NftView;
  signatories: Party[];
}

const NFT_CONTENT_HASH_KEY = `${PROFILE_NAMESPACE}nft-content-hash`;

const NFT_DESCRIPTION_KEY = `${PROFILE_NAMESPACE}nft-description`;

/** `definedNftMetaKeys`. */
export const DEFINED_NFT_META_KEYS: readonly string[] = [
  'nft-name',
  'nft-description',
  'nft-image',
  'nft-uri',
  'nft-content-hash',
  'nft-confidentiality-ref',
].map((key) => `${PROFILE_NAMESPACE}${key}`);

/** Daml's `show` of a party: the party id in single quotes. */
const showParty = (party: Party) => `'${party}'`;

/** `splitOnFirst`. */
function splitOnFirst(separator: string, text: string): [string, string] | undefined {
  const index = text.indexOf(separator);
  return index < 0 ? undefined : [text.slice(0, index), text.slice(index + separator.length)];
}

/** `collectionIdProblems`: a collection id is non-empty and has no `/`. `NftRules_DeclareCollection` requires none. */
export function collectionIdProblems(collectionId: string): string[] {
  return [
    ...(collectionId === '' ? ['collectionId: must be non-empty'] : []),
    ...(collectionId.includes('/') ? ["collectionId: must not contain '/'"] : []),
  ];
}

/** `parseNftInstrumentIdText`. */
export function parseNftInstrumentIdText(id: string): { collectionId: string; tokenId: string } | undefined {
  if (!id.startsWith(NFT_ID_NAMESPACE)) return undefined;
  const split = splitOnFirst('/', id.slice(NFT_ID_NAMESPACE.length));
  if (split === undefined) return undefined;
  const [collectionId, tokenId] = split;
  // tokenIdProblems: non-empty.
  if (collectionIdProblems(collectionId).length > 0 || tokenId === '') return undefined;
  return { collectionId, tokenId };
}

/** Whether a Daml `Decimal`, as the JSON API encodes it (`"1.0000000000"`), is exactly 1. */
function isOne(amount: string): boolean {
  return /^1(\.0*)?$/.test(amount.trim());
}

function contentHashProblems(value: string): string[] {
  const [algorithm, hex] = splitOnFirst(':', value) ?? [value, ''];
  const wellFormed =
    algorithm !== '' &&
    hex !== '' &&
    /^[a-z0-9-]+$/.test(algorithm) &&
    /^[0-9a-fA-F]+$/.test(hex) &&
    (algorithm !== 'sha256' || hex.length === 64);
  return wellFormed ? [] : [`meta: ${NFT_CONTENT_HASH_KEY} must be <algorithm>:<hex>, such as sha256:<64 hex digits>`];
}

/** `nftMetaProblems`. */
export function nftMetaProblems(values: Readonly<Record<string, string>>): string[] {
  // Daml's TextMap.toList is sorted by key.
  const entries = Object.entries(values).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const contentHash = values[NFT_CONTENT_HASH_KEY];
  return [
    ...(values[NFT_NAME_KEY] === undefined ? [`meta: ${NFT_NAME_KEY} is required`] : []),
    ...entries
      .filter(([key, value]) => DEFINED_NFT_META_KEYS.includes(key) && key !== NFT_DESCRIPTION_KEY && value === '')
      .map(([key]) => `meta: ${key} must be non-empty`),
    ...entries
      .filter(([key]) => key.startsWith(`${PROFILE_NAMESPACE}nft-`) && !DEFINED_NFT_META_KEYS.includes(key))
      .map(([key]) => `meta: ${key} is reserved for later versions of the profile`),
    ...(contentHash === undefined ? [] : contentHashProblems(contentHash)),
  ];
}

/** `nftHoldingProblems`. */
export function nftHoldingProblems(holding: HoldingView): string[] {
  return [
    ...(isOne(holding.amount) ? [] : ['amount: must be 1.0']),
    ...(holding.account.owner === null ? ['account.owner: must be set'] : []),
    ...(parseNftInstrumentIdText(holding.instrumentId.id) === undefined
      ? [`instrumentId.id: must have the form ${NFT_ID_NAMESPACE}<collectionId>/<tokenId>`]
      : []),
    ...nftMetaProblems(holding.meta.values),
  ];
}

/**
 * `publicFetchProblems`: the item's registry is the expected one and signed the holding, every other party the verifier
 * requires (typically the registry's operators) signed it too, and the holding conforms. An empty list means the item
 * passes.
 */
export function publicFetchProblems(
  expectedAdmin: Party,
  requiredSignatories: readonly Party[],
  result: PublicFetchResult
): string[] {
  const required = [...new Set([expectedAdmin, ...requiredSignatories])];
  return [
    ...(result.holdingView.instrumentId.admin === expectedAdmin
      ? []
      : ['instrumentId.admin: is not the expected registry']),
    ...required
      .filter((party) => !result.signatories.includes(party))
      .map((party) => `signatories: ${showParty(party)} did not sign the holding`),
    ...nftHoldingProblems(result.holdingView),
  ];
}
