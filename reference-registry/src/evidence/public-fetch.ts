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

const NFT_EXPIRES_AT_KEY = `${PROFILE_NAMESPACE}nft-expires-at`;
const NFT_ROYALTY_BPS_KEY = `${PROFILE_NAMESPACE}nft-royalty-bps`;
const NFT_ROYALTY_RECIPIENT_KEY = `${PROFILE_NAMESPACE}nft-royalty-recipient`;
const NFT_CONTENT_FINAL_KEY = `${PROFILE_NAMESPACE}nft-content-final`;

/** `nftModeKey` and `nftRevocableKey`: they describe an offered item, in the offer's `meta`. */
const NFT_OFFER_KEYS: readonly string[] = [`${PROFILE_NAMESPACE}nft-mode`, `${PROFILE_NAMESPACE}nft-revocable`];

/** `definedNftMetaKeys`. */
export const DEFINED_NFT_META_KEYS: readonly string[] = [
  'nft-name',
  'nft-description',
  'nft-image',
  'nft-uri',
  'nft-content-hash',
  'nft-confidentiality-ref',
  'nft-collection-name',
  'nft-collection-uri',
  'nft-expires-at',
  'nft-royalty-bps',
  'nft-royalty-recipient',
  'nft-content-final',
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

/** `expiresAtProblems`: exactly `YYYY-MM-DDThh:mm:ssZ`, and a real date and time from year 1 on. */
function expiresAtProblems(value: string): string[] {
  const time = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(value) ? Date.parse(value) : NaN;
  // An impossible date or hour, such as 02-30 or 24:00:00, is NaN or reads back as another time.
  const wellFormed =
    !Number.isNaN(time) && !value.startsWith('0000') && new Date(time).toISOString() === value.replace('Z', '.000Z');
  return wellFormed ? [] : [`meta: ${NFT_EXPIRES_AT_KEY} must be a UTC time, such as 2027-01-31T23:59:59Z`];
}

/** `royaltyProblems`. A party id is what Daml's `partyFromText` accepts. */
function royaltyProblems(bps: string | undefined, recipient: string | undefined): string[] {
  return [
    ...((bps === undefined) === (recipient === undefined)
      ? []
      : [`meta: ${NFT_ROYALTY_BPS_KEY} and ${NFT_ROYALTY_RECIPIENT_KEY} must be set together`]),
    ...(bps === undefined || (/^[1-9]\d{0,4}$/.test(bps) && Number(bps) <= 10_000)
      ? []
      : [`meta: ${NFT_ROYALTY_BPS_KEY} must be a whole number from 1 to 10000`]),
    ...(recipient === undefined || /^[A-Za-z0-9:_\- ]{1,255}$/.test(recipient)
      ? []
      : [`meta: ${NFT_ROYALTY_RECIPIENT_KEY} must be a party id`]),
  ];
}

/** `nftMetaProblems`. */
export function nftMetaProblems(values: Readonly<Record<string, string>>): string[] {
  // Daml's TextMap.toList is sorted by key.
  const entries = Object.entries(values).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const contentHash = values[NFT_CONTENT_HASH_KEY];
  const expiresAt = values[NFT_EXPIRES_AT_KEY];
  const contentFinal = values[NFT_CONTENT_FINAL_KEY];
  return [
    ...(values[NFT_NAME_KEY] === undefined ? [`meta: ${NFT_NAME_KEY} is required`] : []),
    ...entries
      .filter(([key, value]) => DEFINED_NFT_META_KEYS.includes(key) && key !== NFT_DESCRIPTION_KEY && value === '')
      .map(([key]) => `meta: ${key} must be non-empty`),
    ...(contentHash === undefined ? [] : contentHashProblems(contentHash)),
    ...(expiresAt === undefined ? [] : expiresAtProblems(expiresAt)),
    ...royaltyProblems(values[NFT_ROYALTY_BPS_KEY], values[NFT_ROYALTY_RECIPIENT_KEY]),
    ...(contentFinal === undefined || contentFinal === 'true'
      ? []
      : [`meta: ${NFT_CONTENT_FINAL_KEY} must be true, or left out`]),
    ...NFT_OFFER_KEYS.filter((key) => values[key] !== undefined).map(
      (key) => `meta: ${key} describes an offer and is not set on an item`
    ),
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
 * requires (typically the registry's operators) signed it too, the owner signed it if it is declared not revocable, and
 * the holding conforms. An empty list means the item passes.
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
    ...(result.nftView.revocable === false &&
    result.holdingView.account.owner !== null &&
    !result.signatories.includes(result.holdingView.account.owner)
      ? ['signatories: the owner did not sign an item declared not revocable']
      : []),
    ...nftHoldingProblems(result.holdingView),
  ];
}
