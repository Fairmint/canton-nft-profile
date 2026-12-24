# NFT reader

Reads items of the Canton NFT Profile
([CIP-0133](https://github.com/canton-foundation/cips/blob/main/cip-0133/cip-0133.md)) from the
Ledger JSON API v2, in TypeScript, for wallets, indexers and venues. It has no dependencies and
makes no requests: you pass it JSON, and it runs in a browser or in Node.js.

It decides the cases that are easy to get wrong:

- a holding that its registry did not sign, which anyone can create;
- a soulbound or locked item, for which a wallet must offer no transfer;
- an `Nft` view that is missing or cannot be read, which does not make an item an ordinary token;
- two `Nft` views on one item, which it has when it implements two versions of the interface;
- a balance that claims to be an item: the amount of an item is always 1.

It reads. It does not accept, transfer or burn: see
[docs/wallets.md](https://github.com/Fairmint/canton-nft-profile/blob/main/docs/wallets.md#accept-reject-or-withdraw)
for those requests.

## Use it

The package will be `@fairmint/canton-nft-profile-reader` on npm. It is not there yet. Build a
tarball and install it in your project:

```bash
cd nft-reader
npm ci
npm pack          # builds dist/ and writes fairmint-canton-nft-profile-reader-0.0.1.tgz
```

Query the active contracts as
[docs/wallets.md](https://github.com/Fairmint/canton-nft-profile/blob/main/docs/wallets.md#find-a-users-items)
shows, with the interface ids `HOLDING_INTERFACE_ID` and `NFT_INTERFACE_ID`. Then:

```ts
import { readHoldingEvent, readItem } from '@fairmint/canton-nft-profile-reader';

// Locks expire by the ledger's clock. A minute's margin keeps a lock for a wallet whose clock is ahead.
const now = new Date(Date.now() - 60_000);

// `entries` is the parsed answer of POST /v2/state/active-contracts.
for (const entry of entries) {
  const event = entry.contractEntry?.JsActiveContract?.createdEvent;
  if (event === undefined) continue;

  const reading = readHoldingEvent(event, { now });
  if (reading.status !== 'holding') continue; // see the first table below
  const { holding } = reading;
  if (holding.owner !== user) continue;

  // The provider of an account must authorize a transfer too, so the user alone cannot make one.
  const userAlone = holding.provider === null;
  const result = readItem(holding); // see the second table below
  if (result.status === 'item') {
    const { content, transferable } = result.item;
    showItem(content.name, content.image, transferable && userAlone);
  } else if (result.status === 'invalid') {
    showInvalidItem(holding.instrumentId, result.problems); // offer no transfer
  } else {
    showToken(holding.instrumentId, holding.amount, !holding.locked && userAlone);
  }
}
```

`readHoldingEvent` returns:

| `status`     | Meaning                                                                                                                                                 |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `holding`    | A holding signed by the registry it names                                                                                                               |
| `unsigned`   | The registry it names did not sign it. Do not show it                                                                                                   |
| `none`       | No `Holding` view: another kind of contract, or the query did not ask for the view                                                                      |
| `unreadable` | The event is malformed, or the ledger could not compute its `Holding` view. Anyone can create a contract like that, so log it and do not alarm the user |

`readItem` returns:

| `status`  | Meaning                                                                                            |
| --------- | -------------------------------------------------------------------------------------------------- |
| `item`    | An item. `item.problems` lists what its registry wrote against the profile, such as a missing name |
| `invalid` | It claims to be an item but cannot be relied on as one. `problems` says why. Offer no transfer     |
| `token`   | An ordinary token                                                                                  |

A wallet library that keeps a holding's raw interface views can skip `readHoldingEvent` and pass its
own object to `readItem`, if it has the fields of `NftProfileHolding`. The library must then check
the registry's signature itself.

### Ask for every view you need

The ledger returns only the views that the query names.

- **The later Splice interface.** `NFT_INTERFACE_ID` names a placeholder package. Splice is expected
  to publish the same interface as `splice-api-token-non-fungible-v1`. The reader already decodes
  it, but you must then add `#splice-api-token-non-fungible-v1:Splice.Api.Token.NonFungible.V1:Nft`
  to the query. Without it, the reader reports an item of that interface as `invalid`, and cannot
  see that two views of one item differ.
- **Credentials.** `item.credential` and `holdingCredentialOf` need `CREDENTIAL_INTERFACE_ID` in the
  query. Without it they are `undefined`.

A participant that does not know a package refuses the whole query with
`404 PACKAGE_NAMES_NOT_FOUND`. Leave that interface out and ask again.

## What it does not check

- **Which registries you trust.** Anyone can be a registry. For one that you know, also compare its
  operators with `holding.signatories` and its package with `holding.templateId`. See
  [Safety checks](https://github.com/Fairmint/canton-nft-profile/blob/main/docs/wallets.md#safety-checks).
- **The content.** `item.content` is the registry's text. Escape it, and check the scheme of a URI
  before you load it.
- **Whether an item has expired.** `readItem` accepts an expired item, which is still its owner's.
  If you rely on the item, call `nftValidity`.
- **Whether a credential is valid today.** Compare its `validFrom` and `validUntil` with the time.
- **Who must authorize a transfer.** `transferable` and `canOfferTransfer` say only that the item is
  neither soulbound nor locked. If its account has a `provider`, a transfer needs the owner and the
  provider. Offer one only if your wallet can get both. The transfer's `sender` is the whole
  account: `{ owner: holding.owner, provider: holding.provider, id: holding.accountId }`.
- **Whether a contract is still active.** It reads what you pass.

## Other functions

| Function                                      | Use                                                                        |
| --------------------------------------------- | -------------------------------------------------------------------------- |
| `parseNftInstrumentId`, `nftInstrumentIdText` | Split an instrument id into collection and token, and build one            |
| `nftMetaProblems`, `renderNftMetadata`        | For issuers: check metadata against section 7 of the CIP, and write it     |
| `nftValidity`                                 | Whether an item is past its `cip-133/nft-expires-at`, at a time you give   |
| `readNftOfferTerms`                           | What an offer says of its item: soulbound, revocable                       |
| `holdingCredentialOf`, `credentialClaim`      | Read an item that is also a `Credential` of the draft Credentials Standard |
| `readNftView`, `readCredentialView`           | Decode one view, for example from the result of a choice                   |

## Develop

Tests need Node.js 24, which runs TypeScript directly.

```bash
npm ci
npm run typecheck
npm test
npm run build
```
