// SPDX-License-Identifier: Apache-2.0

/**
 * The interfaces this package reads, by package name, which the Ledger JSON API accepts in filters.
 *
 * The packages of `Nft` and `Credential` carry a `fairmint-placeholder-` prefix until Splice publishes
 * `splice-api-token-non-fungible-v1` and `splice-api-credential-record-v1`. The readers find a view by its module and
 * interface name, so they also decode the views of those packages. But the ledger returns only the views that a query
 * asks for. Once Splice publishes its packages, add their interface ids to the query.
 */

/** `Nft`, the interface of the Canton NFT Profile (CIP-0133, section 8). */
export const NFT_INTERFACE_ID =
  '#fairmint-placeholder-splice-api-token-non-fungible-v1:Splice.Api.Token.NonFungible.V1:Nft';

/** `Credential`, the interface of the draft Credentials Standard (canton-foundation/cips#204). */
export const CREDENTIAL_INTERFACE_ID =
  '#fairmint-placeholder-splice-api-credential-record-v1:Splice.Api.Credential.RecordV1:Credential';

/** `Holding` of Token Standard V2 (CIP-0112). */
export const HOLDING_INTERFACE_ID = '#splice-api-token-holding-v2:Splice.Api.Token.HoldingV2:Holding';

/** `Module:Entity` of an identifier, whether it names the package by id or by name. */
export function qualifiedName(id: string): string {
  const first = id.indexOf(':');
  return first < 0 ? id : id.slice(first + 1);
}
