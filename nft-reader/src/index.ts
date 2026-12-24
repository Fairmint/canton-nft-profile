// SPDX-License-Identifier: Apache-2.0

export { CREDENTIAL_INTERFACE_ID, HOLDING_INTERFACE_ID, NFT_INTERFACE_ID } from './interfaces.ts';
export { readHoldingEvent, type HoldingReading, type LedgerHolding, type ReadHoldingOptions } from './events.ts';
export type {
  CredentialClaim,
  CredentialView,
  InstrumentId,
  Metadata,
  NftMode,
  NftUniqueness,
  NftView,
} from './types.ts';
export {
  NFT_ID_NAMESPACE,
  NFT_META_KEYS,
  NFT_OFFER_KEYS,
  NFT_PROFILE_NAMESPACE,
  nftMetaProblems,
  nftValidity,
  readNftContent,
  readNftOfferTerms,
  renderNftMetadata,
  type NftContent,
  type NftContentField,
  type NftOfferTerms,
  type NftValidity,
} from './metadata.ts';
export { nftInstrumentIdText, parseNftInstrumentId, type NftInstrumentIdParts } from './instrumentId.ts';
export { credentialClaim, holderCanRevokeCredential, readCredentialView, readNftView } from './views.ts';
export {
  canOfferTransfer,
  credentialViewOf,
  holdingCredentialOf,
  interfaceViewOf,
  isSoulbound,
  nftContentOf,
  nftViewOf,
  readItem,
  readNftViewOf,
  type ItemReading,
  type NftItem,
  type NftProfileHolding,
  type ViewReading,
  type WithInterfaceViews,
} from './wallet.ts';
