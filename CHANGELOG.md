# Changelog

This file lists what changed in the Daml packages, by version. `NftProfileUtils-v01` and
`NftProfileReference-v01` share a version number, and the section titles below are that number. The
two interface packages are at 0.0.1. The conformance suite and the TypeScript reader have numbers of
their own. The registry server has none: it belongs to the packages it is published with.

**0.1.0 is the first public release.** If you start with it, you need only its package ids. No
earlier version was published publicly. Versions 0.0.1 and 0.0.2 were test versions on DevNet. They
are described because contracts created by them may exist there. Version 0.0.3 was never deployed to
a network, so it is not in the table below. Version 0.2.0 was a test version on DevNet. In 0.2.1,
`NftRevokedLock_Close` can close an allocation of which several items were revoked alone, and it
checks more. A record made by 0.2.0 can be closed only by naming its transfer or allocation. If that
has ended, the registry and its operators archive the record.

Only the latest version is maintained. See [Versioning](CONTRIBUTING.md#versioning).

## Package ids

A template or interface is this code only if its package id is in this table. The same list is in
[`released-packages.json`](released-packages.json) for programs, and `npm run check:package-ids`
compares it with the DARs you built.

| Package | Version | Package id | SHA-256 of the DAR | SDK |
| --- | --- | --- | --- | --- |
| `fairmint-placeholder-splice-api-token-non-fungible-v1` | 0.0.1 | `d5b22f5f1ff8f54e88068f7799205dc6078bff7b55123e6b13ce9a6e18af75a9` | `1fbf08756ff4d86a43ae67c562d0155a2cf3a2d22f3869b774875826dcb8d66b` | 3.4.10 |
| `fairmint-placeholder-splice-api-credential-record-v1` | 0.0.1 | `91d3e010334fe872dca8e746e248694e2772263dbc3060061e2d9649e24f8734` | `60304e602ea8a34dee36775312182d12e22ad52035f6ae8f798ac9db5f9db322` | 3.4.10 |
| `NftProfileUtils-v01` | 0.0.2 | `3d49c5d4057d3278186fd43c4ae63e7e56d328d6b57994eb65a8229d7c138308` | `89075bcf0c1f85d207564ba9ae64afdff090606dacd1e0dd61b92d8dd4c1d2b6` | 3.4.10 |
| `NftProfileUtils-v01` | 0.1.0 | `b9f2582a1327a3c7976b0fffbc7f5a31d42761353b42b51c7c5182dbabfb0bf1` | `9fdf99c69bc4943f4b6b4685f119841cea77fe80566742ddc22b09e24f66454d` | 3.4.10 |
| `NftProfileUtils-v01` | 0.2.0 | `70d95b312bfc1843d394155f3578f4e41952ca26380c697b1be2b58c92e02284` | `e4ffd126c464d5f15f95f99583ec307b5a560e7e862916aa52d20d118eed1394` | 3.4.10 |
| `NftProfileUtils-v01` | 0.2.1 | `aa3b61e55baea5d513689d03273d2bf8495f8e47ecb5a525f2904c2f4d66bf5c` | `4b3c60a61b82848a3de4728e70814f61b6f98ffb5208cc97598f02c1dfbb07bd` | 3.4.10 |
| `NftProfileReference-v01` | 0.0.2 | `d69a59c7b8b9f594b93ccedbb174ef56642c2cc1ea0f1fcf48ae8b316302046b` | `ac32adeea835c3ff8dd08fcad7172bc28b3b8449c7817d3e2f342d8bac33b50c` | 3.4.10 |
| `NftProfileReference-v01` | 0.1.0 | `c1aa59a6edb5ddb305016d91d938fc8f2d8890caf603c7397c49e39b38240f47` | `1ec601b233cf7bb2359b01e93b478481be57c81f9a0c0547a7cc7a7d857939f1` | 3.4.10 |
| `NftProfileReference-v01` | 0.2.0 | `f8feb0a537b611012a518d2b6c45ffc456f7331495848ed6ddfc6b7aa84ca027` | `fdd0f6cb518d3ee610ad01aca3e735a1d38f93c7d14c3697085be408eb6c7894` | 3.4.10 |
| `NftProfileReference-v01` | 0.2.1 | `706011c8a3e348377aff80058af8b46580ec82ac39670f13866f07f314f6fae3` | `f2cb18c4343a937193d4d340460a9a86f30a4dbeed68f8b05e41faec2b142ba5` | 3.4.10 |
| `NftProfileConformance-v01` | 0.1.0 | `4339e7d068c026eb845ab232962417435ad8713339421aaa244c9abdca7ef84c` | `0d73e3d0f8a19f2555bb8603ead660a3aa09588e9a08978b34ff07d28080799b` | 3.4.10 |
| `NftProfileConformance-v01` | 0.2.0 | `5987702dce8834d536abb767c5945cbee66f68863ecd82287266648a9fd16b01` | `49b3c312b80db4c46183b3df86bb3ec0c1e9dce3744a0d558f8a74ee6b7507c3` | 3.4.10 |
| `NftProfileConformance-v01` | 0.2.1 | `b8140b5ddd22713bdd9dd7d3907ad2fbd02f7d72cb2c580e19cead653e98a993` | `332693e8e3186be7c7b681e3af93fc1f7904101c320a96339ddf4f9533fc51d5` | 3.4.10 |

## 0.2.1

This version adds six optional metadata keys. They are among the proposed changes to CIP-0133 that
the [specification](docs/specification/cip-0133.md) includes.

**Helpers, `NftProfileUtils-v01`**

- `nftMetaProblems` accepts and checks `cip-133/nft-collection-name`, `cip-133/nft-collection-uri`,
  `cip-133/nft-expires-at`, `cip-133/nft-royalty-bps` and `cip-133/nft-royalty-recipient`. Version
  0.1.0 refuses them, because the approved CIP reserves them.
- `cip-133/nft-content-final`, set to `true`, says that the item's metadata never changes again.
  `nftMetaProblems` checks it, and `contentChangeProblems` refuses a change of such an item.
- `nftMetaProblems` no longer refuses a `cip-133/nft-*` key that it does not know. So a key that the
  profile adds later does not need a new version of this package.
- `parseNftExpiresAt` and `parseNftRoyaltyBps` read the values. The keys have constants, such as
  `nftExpiresAtKey`.
- `publicFetchProblems` also reports an item declared `revocable = Some False` that its owner did
  not sign.
- `nftInstructionMeta` builds the metadata of an offer. The two keys that describe an offered item,
  `cip-133/nft-mode` and `cip-133/nft-revocable`, have constants, and `nftMetaProblems` refuses them
  on an item.
- `accountKeyProblems` refuses metadata whose keys say who owns or holds the item.

**Reference registry, `NftProfileReference-v01`**

- Items can have these keys, and the view of a transfer or mint offer shows them. No choice acts on
  an expiry or a royalty: an expired item can still be transferred, and no royalty is collected.
- `NftHolding_UpdateContent` refuses to change an item whose content is marked final.
- One allocation can send and receive several items (`furtherItems`).
- The lock of a pending transfer ends at the transfer's `executeBefore`. After that the owner can
  use the item without closing the transfer first. In 0.1.0 the lock stayed until someone closed it.
- The registry can revoke a locked item without the transfer or allocation that locked it. The
  locked contract becomes an `NftRevokedLock`, so that the transfer or allocation can still be
  closed. One close can cover several revoked items of an allocation.
- `NftPreapproval_Dismiss` lets the registry end a pre-approval of its own items.
- A settlement batch without allocations is refused.
- Issuing an item, or changing its metadata, refuses keys that name the item's account.

**Conformance suite, `NftProfileConformance-v01`**

- Items with these keys pass if the values are well formed, and so do items with a `cip-133/nft-*`
  key that the suite does not know. Suite 0.1.0 fails both.
- `content change` also checks that an item marked final cannot change, if the registry takes the
  mark.
- `burn` also checks that the owner cannot burn a part of an item, two items at once, or an item at
  or after `executeBefore`, and that the registry cannot burn an item through the transfer factory
  alone, unless the item says `revocable = Some True`. `transfer` and `allocation swap` also check
  that a locked item cannot be burned.
- `custody` is now a required check. The proposed amendment requires it, the approved text does not.
- New checks: `several items in one allocation`, `counterfeit inputs` (a contract that only looks
  like an item of the registry is refused) and `offer description`.

**TypeScript reader, `nft-reader`**

- `readNftContent`, `renderNftMetadata` and `nftMetaProblems` know the six keys. `nftValidity` says
  whether an item is valid, expired or has an expiry that cannot be read.
- `readNftOfferTerms` says whether an offered item is soulbound and whether it can be revoked.
- `nftMetaProblems` no longer reports a `cip-133/nft-*` key that it does not know.

### Upgrading from 0.1.0

New fields are optional, and no choice or field was removed, so contracts of 0.1.0 need no
migration. A transfer opened with 0.1.0 keeps its lock without an end: close it, or let the registry
expire it.

Vet 0.2.1 on every participant that hosts a party of the registry's contracts before you use it. A
participant that knows only 0.1.0 refuses items with a new key and contracts that use a new field.

Then stop vetting 0.1.0 (see [`MAINTAINERS.md`](MAINTAINERS.md#after-a-release)). As long as it is
vetted, a party can still choose to act by its rules.

## 0.1.0

### Changes since 0.0.2

**Reference registry, `NftProfileReference-v01`**

- `NftRulesProposal` sets up a registry with independent operators, who approve one by one instead
  of in one submission.
- `NftRules_UpdateSettings` changes the operators and the burn policy.
  `NftCollection_ReplaceOperators` and `NftHolding_ReplaceOperators` then move existing contracts to
  the new operators.
- `NftOperatorChangeProposal` and `NftOperatorChange` collect the signatures for such a change once,
  so that they are not needed again for each item.
- `NftRules_DeclareCollections` and `NftRules_OfferMints` do several collections or mint offers in
  one transaction. A batch updates the uniqueness record of each collection once.
- `NftPreapproval` lets a holder agree in advance to receive a registry's items, limited to named
  operators, to some collections and until an expiry if the holder wants. A mint that names it
  arrives without an accept step, and so does a transfer if it covers transfers. Without one, a mint
  is still an offer. The registry server finds the receiver's pre-approval for a transfer and
  answers `transferKind` `direct`.
- `NftTransferInstruction_Expire` lets the registry close a transfer or mint offer that has passed
  its `executeBefore`. The item of a transfer is unlocked in its sender's account.
- A pending transfer has a new field `item`, so the receiver can read what it is offered. The
  token-standard view of a transfer or mint offer shows the item's `cip-133/nft-*` keys, its mode
  and whether it is revocable, in `meta`.
- Choices compare the ledger time only with deadlines and no longer read the current time. A
  transaction can be prepared and signed well before it is submitted, as far as these choices are
  concerned.
- An instrument id that contains the full party id of the receiving account's owner or provider is
  refused.

**Helpers, `NftProfileUtils-v01`**

- `instrumentIdPrivacyProblems` finds the party id of an account in an instrument id.
- `nftViewProblems` checks an item's `Nft` view. It was in the reference package.
- `contentChangeProblems` also refuses a change of `revocable` or `supersedes`.
- `nftMetaProblems` accepts an empty `cip-133/nft-description`, so an item may have one.

**Conformance suite, `NftProfileConformance-v01`**

- The first release of the suite. It checks any implementation of the profile through an adapter,
  and reports each named check as passed, failed, warned or skipped. `minimalAdapter` is the
  shortest way to start, and
  [`Test/daml/NftConformance/ExampleAdapter.daml`](Test/daml/NftConformance/ExampleAdapter.daml) is
  a small worked example. Rules the profile only recommends are warnings, unless the adapter sets
  `strict = True`.

**Registry server, [`reference-registry/`](reference-registry/README.md)**

- The first release of the server. It answers the token standard's HTTP API for a registry that uses
  `NftProfileReference-v01`, or a renamed copy of it. It has health checks, a listing policy with
  private items by default, and an interface for your own item index. Its README states its limits.

**TypeScript reader, [`nft-reader/`](nft-reader/README.md) 0.0.1**

- The first release. It reads items from created events of the JSON Ledger API, checks that the
  registry signed them, and says whether a wallet may offer a transfer. It has no dependencies.

**Repository**

- [`examples/quickstart/`](examples/quickstart/README.md), a complete script that issues, transfers
  and burns an item.
- The list of package ids above, and `npm run check:package-ids` to compare it with your build.
- [`SECURITY.md`](SECURITY.md) and [`MAINTAINERS.md`](MAINTAINERS.md).

### Upgrading from 0.0.2

1. Vet 0.1.0 on every participant that hosts a party of the registry's contracts: the registry, its
   operators, owners, receivers, account providers and executors.
2. Only then use it. A transfer created by 0.1.0 has the field `item` set, and under Daml's upgrade
   rules code that knows only 0.0.2 cannot read such a contract. The new templates and choices do
   not exist in 0.0.2.

Contracts created by 0.0.2 keep working under 0.1.0 and need no migration:

- Rules, collection records, items and allocations have the same fields, and pass the same or looser
  checks.
- An open transfer created by 0.0.2 can still be accepted, rejected and withdrawn, and the registry
  can expire it. Its `item` is `None`, so its view shows no item metadata. A wallet must treat the
  missing mode as unknown.

The packages pass Daml's static upgrade check against 0.0.2, with warnings about changed
expressions: the `ensure` clause of `NftTransferInstruction` has a check of the new field. A network
on which some participants have only 0.0.2 has not been tested.

Behaviour that existing clients can notice:

- `NftRules_OfferMint` exercises `NftCollection_ReserveAll` on the uniqueness record, not
  `NftCollection_Reserve`. It has a new optional argument, `preapprovalCid`. Its result is the same.
- The `createdAt` of an allocation is the `requestedAt` its authorizer gave, not the ledger time.
- The `meta` of a transfer instruction's view is no longer empty.
- Some refusal texts are different.

### Breaking for Daml code that uses the packages' functions

Contracts and choices are upgrade-compatible. These functions are not. They matter only if your own
Daml code imports them:

- `Nft.Profile.Reference.isUnlocked` is now `Optional Lock -> Update Bool`. It was
  `Time -> Optional Lock -> Bool`. Drop the time argument and bind the result with `<-`.
- `Nft.Profile.Reference.returnToSender` takes an action that returns the event log, instead of the
  choice's `ExtraArgs`. Pass `eventLogFromContext admin extraArgs` for the old behaviour.
- A `with` block for `NftRules_OfferMint` must set the new field `preapprovalCid`. Use `None` for an
  offer.
- `nftViewProblems` moved from `Nft.Profile.Reference` to `Nft.Profile.Utils`.
- An `Adapter` written for a copy of the conformance suite from before this release does not
  compile. `offerMint` takes an account, `transferFactory`, `allocationFactory` and
  `settlementFactory` take the arguments of the choice, `instructionArgs` and `allocationArgs` take
  the action, and `strict` is new. The comments on `Adapter` in
  [`Conformance.daml`](NftProfileConformance/daml/Nft/Profile/Conformance.daml) describe each field.

## 0.0.3

Never deployed to a network or published publicly. The changes that 0.1.0 lists were made in it,
except pre-approvals, which are new in 0.1.0.

## 0.0.2

A DevNet test version. Not published.

- Instrument ids use the prefix `cip-133/` and metadata keys use `cip-133/nft-*`, as the approved
  CIP-0133 defines them. Version 0.0.1 used the placeholder `cip-tbd-nft/`.

**Upgrading from 0.0.1.** An item created under 0.0.1 keeps its old id and keys, which fail the
`ensure` clause of every later version. Once a later version is vetted, any use of such an item
through it fails. Only a command pinned to the 0.0.1 package id, such as an archive, still works on
it. Archive or replace such items before you upgrade.

## 0.0.1

A DevNet test version. Not published. The first version of the interface packages,
`NftProfileUtils-v01` and `NftProfileReference-v01`. The interface packages have not changed since.
