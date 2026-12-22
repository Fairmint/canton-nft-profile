// SPDX-License-Identifier: Apache-2.0

/**
 * JSON Ledger API v2 encodings of the `Nft` and `Credential` interface views: `Party` values are party ID strings,
 * `Optional` values the value or `null`, `Time` an RFC 3339 string and enums their constructor name.
 */
/** The registry's party and its id for the instrument. Two registries can use the same `id`, so compare both. */
export type InstrumentId = {
  admin: string;
  id: string;
};

/** `Splice.Api.Token.MetadataV1.Metadata`. */
export type Metadata = {
  values: Record<string, string>;
};

/** `Splice.Api.Token.NonFungible.V1.NftMode`. */
export type NftMode = 'NftMode_Transferable' | 'NftMode_Soulbound';

/** `Splice.Api.Token.NonFungible.V1.NftUniqueness`. */
export type NftUniqueness = 'NftUniqueness_Enforced' | 'NftUniqueness_Policy';

/**
 * `Splice.Api.Token.NonFungible.V1.NftView`. `uniqueness`, `revocable` and `supersedes` are the registry's statements;
 * `null` makes no claim.
 */
export type NftView = {
  mode: NftMode;
  uniqueness: NftUniqueness | null;
  /** Whether the registry can burn the item without the owner's authority. */
  revocable: boolean | null;
  /** The instrument this item replaces (a reissue), if any. */
  supersedes: InstrumentId | null;
};

/** `Splice.Api.Credential.RecordV1.Claim`. A `null` subject means the holder. */
export type CredentialClaim = {
  subject: string | null;
  /** Namespaced: `<DNS name or cip-<nr>>/<property>`. */
  property: string;
  value: string;
};

/** `Splice.Api.Credential.RecordV1.CredentialView`. */
export type CredentialView = {
  admin: string;
  issuer: string;
  holder: string;
  claims: CredentialClaim[];
  validFrom: string | null;
  validUntil: string | null;
  createdAt: string | null;
  /** When the registry may archive the record (not the credential's validity). */
  expiresAt: string | null;
  /** The groups of parties that may jointly revoke the credential. */
  revokableBy: string[][];
  meta: Metadata;
};
