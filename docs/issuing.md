# Issue items with the reference

For issuers and registry operators who use `NftProfileReference` as it is. The
[quickstart](../examples/quickstart/README.md) shows as code how to set up a registry, declare
collections, issue items, change content, burn and revoke. The sections on the other steps link to
the test that shows them.

- [Roles](#roles)
- [Choose a configuration](#choose-a-configuration)
- [Set up the registry](#set-up-the-registry)
- [Declare collections](#declare-collections)
- [Choose how uniqueness is upheld](#choose-how-uniqueness-is-upheld)
- [Choose ids and content](#choose-ids-and-content)
- [Issue items](#issue-items)
- [Pre-approval](#pre-approval)
- [Sell an item](#sell-an-item)
- [Change content, revoke and burn](#change-content-revoke-and-burn)
- [Close lapsed offers and transfers](#close-lapsed-offers-and-transfers)
- [Change the settings or the operators](#change-the-settings-or-the-operators)
- [Limits](#limits)

## Roles

- **The registry** (`admin`) is the party that issues items. Its party id is part of every item's
  identity, so it can never change for an issued item.
- **The operators** are parties that sign the registry's rules and every item with it. Their
  signature shows a verifier that an item was created by this code. Choose at least one that is
  independent of the registry. Without one, the ledger still protects an item that its owner signs
  from being moved or burned, but not against a second copy of its id: `Enforced` is then your
  promise, as `Policy` is. See
  [No independent operator](../TRUST-BOUNDARY.md#no-independent-operator). If you issue alone, say
  so where you describe your items.

Operators do not approve each item. But the network needs the participants of an item's signatories
to confirm each transaction. **While an operator's participant is down, the items it signed cannot
move.** Choose operators that run a reliable node.

## Choose a configuration

Three fields are fixed when you issue an item:

| Field        | Values                                                             | Effect                                                                                                                                                                                                                                    |
| ------------ | ------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `mode`       | `NftMode_Transferable`, `NftMode_Soulbound`                        | The owner of a soulbound item can never transfer or sell it                                                                                                                                                                               |
| `revocable`  | `Some False`, `Some True`, `None`                                  | `Some True`: the registry can take the item back alone, and the owner does not sign it. Otherwise the owner signs it, and the ledger refuses to move or burn it without the owner. `None` makes no statement, and works like `Some False` |
| `uniqueness` | `Some NftUniqueness_Enforced`, `Some NftUniqueness_Policy`, `None` | Whether the ledger refuses to issue an id twice. The same for a whole collection                                                                                                                                                          |

`burnsAccepted` applies to the whole registry and can change later.

| Use case               | `mode`       | `revocable`  | `uniqueness` | Notes                                                                                          |
| ---------------------- | ------------ | ------------ | ------------ | ---------------------------------------------------------------------------------------------- |
| Art, numbered editions | Transferable | `Some False` | Enforced     | Each copy is an item with its own id. Set `cip-133/nft-content-hash`                           |
| Tickets                | Transferable | `Some True`  | Policy       | Accept burns, so that a ticket is burned at the door. Revocable, so that you can cancel a show |
| Certificates, badges   | Soulbound    | `Some True`  | Enforced     | A diploma that nobody can take back has `Some False`                                           |
| Licences               | Soulbound    | `Some True`  | Enforced     | Change the terms with a content change                                                         |
| Game items             | Transferable | `Some True`  | Policy       | `Some False` if players must be sure to keep an item. Issue in batches                         |

These are starting points, not rules. CIP-0133
[section 10](https://github.com/canton-foundation/cips/blob/main/cip-0133/cip-0133.md#10-use-cases-informative)
has more use cases, also some for which this profile is the wrong choice.

A buyer of a revocable item must trust you not to take it back. Say in your terms when you revoke.

## Set up the registry

Create an `NftRulesProposal` with the registry, the operators, `burnsAccepted` and your first
collections. Each operator exercises `NftRulesProposal_Approve`, and the last approval creates the
rules contract, `NftRules`. No two parties need to sign one transaction together.

A registry must have only one rules contract, and the ledger cannot check that. The operators do.
Before it approves, an operator:

1. rejects (`NftRulesProposal_Reject`) every other open proposal of this registry that it has
   approved, because an approval stays usable until its proposal ends;
2. then checks that the registry has no rules contract.

If you want other settings than you proposed, withdraw the proposal (`NftRulesProposal_Withdraw`)
before you create a new one.

Then run the [registry server](../reference-registry/README.md), so that wallets can find what they
need to accept and transfer your items. Publish the server's URL, the registry's and operators'
party ids and the [package ids](../README.md#packages-and-package-ids).

## Declare collections

`NftRules_DeclareCollections` adds collections, each with its uniqueness. A declaration is final. It
replaces the rules contract by a new one, so every context and prepared transaction that names the
old one fails. Wallets recover by fetching a new context, but still:

- Declare collections ahead of time, several at once, and not while users are signing.
- Take the new `rulesCid` from the result for your next step.

The rules contract names all your collection ids, and the server gives it to every wallet. Do not
put a secret in a collection id.

## Choose how uniqueness is upheld

Under both `Enforced` and `Policy` you must never issue an id twice, also after the item is burned.
The difference is who makes sure.

- **`Policy`**: you do, in your own system. The ledger accepts a duplicate. Offers do not depend on
  each other, so you can issue in parallel.
- **`Enforced`**: the ledger does. The collection has one record, `NftCollection`, with every id
  ever issued. Each offer reads the record and replaces it.

The cost of `Enforced`: the record grows with each id and is part of each transaction that issues,
and two transactions cannot issue in one collection at the same time. So issue in batches, and split
a large drop into several collections. **Plan for at most 50,000 ids in one enforced collection.**
With UUIDs as token ids and Canton's default limit for a transaction (10 MB), a collection stops at
about 114,000 ids, and sooner with longer ids. It can then issue nothing more, and its record cannot
move to new operators. Use `Policy` if you issue many items at a high rate.

An id stays used even if its offer is rejected, withdrawn or lapses.

## Choose ids and content

The id is `cip-133/id:nft/<collectionId>/<tokenId>`. Everybody with whom the item is shared can read
it, and it is public if your server lists the collection. So:

- Put no name, email address, account number or party id in it. `NftRules_OfferMint` refuses only an
  id that contains the full party id of the receiver.
- If the item is not listed, use a random token id, such as a UUID. The server answers a lookup for
  anyone who knows the id, so a serial number can be guessed.

The content is a map in `meta`. `cip-133/nft-name` is required; an image and a link to a metadata
document are recommended. [wallets.md](wallets.md#show-an-item) says how wallets show them. Put your
own attributes under a DNS prefix that you own:

```haskell
meta = Metadata with
  values = TextMap.fromList
    [ (nftNameKey, "Poster " <> tokenId)
    , (nftImageKey, "https://example.com/posters/" <> tokenId <> ".png")
    , (nftUriKey, "https://example.com/posters/" <> tokenId <> ".json")
    , ("example.com/edition", "first")
    ]
```

### Collection, expiry, royalty and final content

These keys are optional. They need version 0.2.0 of the packages on every participant that handles
the item, and they are proposed for CIP-0133 in an amendment that is not approved yet.

- **Collection:** `nftCollectionNameKey` and `nftCollectionUriKey`. Each item carries its own copy.
  A new value means a content change of each item, so what may change, such as artwork, fits better
  in the document. Everyone who can read the item sees both.
- **Expiry:** `nftExpiresAtKey`, in UTC and exactly in the form `2027-01-31T23:59:59Z`. Nothing
  happens on the ledger at that time. The item stays in the wallet and can still be transferred. The
  app that admits the holder is what checks it. To renew an item, change its content.
- **Royalty:** `nftRoyaltyBpsKey`, from `1` to `10000` (100%), and `nftRoyaltyRecipientKey`, a party
  id. Set both or neither. It tells a venue what you ask for on a resale. Nothing on the ledger
  collects it, and an owner can transfer an item without paying. Everyone who can read the item sees
  the recipient. It has no use on a soulbound item, which cannot be resold.

- **Final content:** `nftContentFinalKey`, set to `true`. From then on `NftHolding_UpdateContent`
  refuses every change of the item's metadata, also to remove the key. Set it when you issue the
  item, or later with a content change, for example after a reveal. It cannot be undone, so leave it
  out if you may have to renew an expiry or correct a mistake. It covers the metadata, not the bytes
  at its URIs: set `nftContentHashKey` too, for the document.

An expiry and a royalty are content, so you can change them on an unlocked item without its owner,
unless its content is final.

## Issue items

An item is issued as an offer that the receiver accepts, so nobody gets an item without consent. The
offer has a deadline, `executeBefore`. A receiver can also agree in advance: see
[Pre-approval](#pre-approval).

`NftRules_OfferMint` offers one item. `NftRules_OfferMints` offers several in one transaction, to
one or many receivers, with one deadline. This offers two items of an enforced collection:

```haskell
batch <- submit gallery $ exerciseCmd newRulesCid NftRules_OfferMints with
  offers =
    [ NftMintOffer (basicAccount alice) (badge 1) None
    , NftMintOffer (basicAccount bob) (badge 2) None ]
  collectionCids = declared.collectionCids
  requestedAt = now
  executeBefore = tomorrow
  reason = "Attended the opening"
```

`collectionCids` names the current record of each enforced collection in the batch, and no other.
The result has the new records, for the next batch. One refused offer refuses the whole batch.

How many items fit in one transaction depends on their content and on the network's limits. Measure
it with your own items.

## Pre-approval

A holder can agree in advance, so that your items arrive without an accept step. The holder's wallet
creates an `NftPreapproval` with one create command:

```haskell
preapprovalCid <- submit alice $ createCmd NftPreapproval with
  admin = gallery
  account = basicAccount alice
  operators = Some [operator]
  collectionIds = Some ["posters"]
  coversTransfers = False
  expiresAt = None
```

- `operators` limits it to items that exactly these operators sign. `Some []` therefore covers only
  items that no operator signs. `None` accepts any, or none: you alone could then deliver an item
  that no operator signed, even with the id of an item you already issued. Tell holders your
  operators. After a change of operators, ask the holders that named the old ones for new
  pre-approvals.
- `collectionIds` limits it to these collections. `None` covers all your collections, also later
  ones.
- `coversTransfers = True` also covers transfers from other holders of your items. Mints are always
  covered. A sender that has seen the pre-approval can use it again for another covered transfer,
  without your server.
- It does not limit how many items arrive.
- It works until `expiresAt`, if set, and until the holder exercises `NftPreapproval_Cancel`. You
  cannot create, change or extend one. For an account with a provider, the owner and the provider
  create it together, and either of them can cancel it.

Name it in `preapprovalCid` of `NftRules_OfferMint`, or of an offer in `NftRules_OfferMints`. The
offer is then created and accepted in one transaction that you submit alone. `holdingCids` in the
result of `NftRules_OfferMints` names the new holdings.

For a transfer, the [registry server](../reference-registry/README.md#transfer-kinds-and-refusals)
looks for a pre-approval that covers it. It answers `direct`, names the pre-approval in the choice
context under `nft-profile-reference/preapproval`, and discloses it to the sender. You can also
exercise `NftPreapproval_Accept` yourself, for an offer or a covered transfer that is still open.

If you name none, the receiver gets an offer as usual. The whole transaction fails if:

- you name one that has expired, was cancelled or does not fit. So look for a valid one before each
  mint.
- a participant of the receiving account's owner or provider is down. It must confirm, which it need
  not for an offer. In a batch, one such receiver stops every item. So keep batches with
  pre-approvals small, and send an offer to a receiver whose participant does not answer.

Who sees a pre-approval: its account's parties and you, always. When it is used, your operators and
the sender of the transfer also see its terms. Anyone who can ask your server for that transfer gets
them too.

A holder that pre-approves relies on you for what arrives, soulbound and revocable items included.
[`TestPreapproval.daml`](../Test/daml/NftConformance/TestPreapproval.daml) shows every case.

## Sell an item

Each side **allocates** what it sends, which locks it, and an **executor** settles. If the executor
settles the item and the payment in one transaction, both move or neither does.

**You depend on the executor for that.** The item and the payment are settled by two registries, and
the ledger does not stop an executor from settling only one of them. Name an executor that both
sides trust, or one that is bound by a contract to settle both together.

An allocation moves an item that exists. To sell a new item, issue it to the registry's own account
first:

1. The registry offers the item to itself and accepts. The item is now inventory.
2. The registry allocates the item to the buyer, and its own account for the payment.
3. The buyer allocates the payment, and its own account for the item.
4. The executor settles both in one transaction, with one `SettlementFactory_SettleBatch` on each
   token's registry. The executor can be the registry or a venue.

`test_primary_sale_from_inventory` in
[`TestReferenceItems.daml`](../Test/daml/NftConformance/TestReferenceItems.daml) is this sale from
start to end. It also shows that when the executor submits both and the payment fails, the item
stays. A sale between two owners is steps 2 to 4.

To sell several items to one buyer, put them all in one allocation, each on its own leg.

Always set a settlement deadline. At the deadline the items are free again, whatever the others do.
Without one, they stay locked until somebody ends the allocation, which also needs the participants
of its executors. A `committed` allocation without a deadline can be ended only by its executors.

## Change content, revoke and burn

| Action         | Choice                                                  | Who                             | Needs                                            |
| -------------- | ------------------------------------------------------- | ------------------------------- | ------------------------------------------------ |
| Change content | `NftHolding_UpdateContent`                              | The registry, without the owner | An unlocked item that is not final, and a reason |
| Revoke         | `NftHolding_Revoke`                                     | The registry, without the owner | `revocable = Some True` and a reason             |
| Burn           | A transfer to the burn account, from the owner's wallet | The owner                       | `burnsAccepted = True`                           |
| Replace        | Revoke or burn, then issue with `supersedes`            | The registry                    | A new id                                         |

**Revoke a locked item.** Name its pending transfer or allocation in `pending`, and both end
together. That needs the participants of the owner, and it fails while one is offline. Then leave
`pending` out: the item alone ends, and an `NftRevokedLock` stays. Nobody can accept or settle what
is left. Close it later with `NftRevokedLock_Close`. If you revoked several items of one allocation
like this, close it once and name the other records in `furtherRecords`. Until then the allocation
cannot be withdrawn. Its other items stay locked until you close it or its deadline passes.
`test_revoke_locked_item_alone` in
[`TestReference.daml`](../Test/daml/NftConformance/TestReference.daml) shows both steps.

**You cannot always revoke at once.** The owner sees the item, so Canton refuses the revocation
while the owner's participant has not vetted the package. The item then still verifies. If others
rely on your revocations, also publish a list of the ids that you have revoked. See
[Whose participants an action needs](../TRUST-BOUNDARY.md#whose-participants-an-action-needs).

Each content change gives the item a new contract id. Its instrument id stays.

## Close lapsed offers and transfers

After `executeBefore`, a transfer can no longer be accepted, and its item is free. The instruction
stays until the receiver rejects it, the sender withdraws it, or the registry exercises
`NftTransferInstruction_Expire`. Run this regularly. It also closes a lapsed mint offer. The item of
a transfer opened before 0.2.0 stays locked until one of these ends the transfer.
`test_expire_transfer` and `test_expire_mint_offer` in
[`TestReferenceItems.daml`](../Test/daml/NftConformance/TestReferenceItems.daml) show both.

`executeBefore` has no upper limit. A sender can lock an item for years, and you cannot change its
content in that time.

## Change the settings or the operators

`NftRules_UpdateSettings` changes `burnsAccepted`. It needs the registry and every operator in one
transaction, and it replaces the rules contract, as a declaration does. See
`test_update_settings_authority` in
[`TestReferenceAdmin.daml`](../Test/daml/NftConformance/TestReferenceAdmin.daml).

To replace operators, every item and every collection record needs new signatures, because each
carries those of the old operators. The registry, every old and every new operator must agree.
`test_operator_change` in
[`TestReferenceOperators.daml`](../Test/daml/NftConformance/TestReferenceOperators.daml) shows these
steps as code:

1. The registry creates an `NftOperatorChangeProposal` with `oldOperators` and `newOperators`. A new
   operator first rejects every open `NftRulesProposal` of this registry that it has approved, as in
   [Set up the registry](#set-up-the-registry). Then each old and new operator exercises
   `NftOperatorChangeProposal_Approve`. The last approval creates an `NftOperatorChange`, which lets
   the registry do the rest alone.
2. Move the rules with `NftOperatorChange_ApplyToRules`.
3. Move every record of an enforced collection with `NftOperatorChange_ApplyToCollections`.
4. Move every item with `NftOperatorChange_ApplyToHoldings`, in batches.
5. Withdraw the mint offers that were open before the change, or wait until they end. An offer that
   is accepted now gives an item that still has the old operators: move that item too.
6. When no item, mint offer or transfer of the old operators is left, any party to the change
   exercises `NftOperatorChange_Cancel`. Until then, the old operators stay.

Use the contract ids that each step returns for the next one, and finish one change before you start
another. In between:

- An item that has not moved yet cannot be transferred, burned or allocated. A collection record
  that has not moved cannot issue.
- A locked item cannot move until its transfer or allocation ends, and mostly you cannot end it. A
  transfer ends when its receiver accepts or rejects it or its sender withdraws it. An allocation
  ends when its owner withdraws it (if it is not `committed`) or its executors cancel it. Otherwise
  you wait for the lock's expiry: `executeBefore`, or the settlement deadline.
- So a holder can keep its item from moving for as long as it likes, with a distant deadline or
  none. Agree with the old operators when you will stop. An item left behind cannot be transferred,
  burned or allocated under the new rules, and moving it later needs the old operators again.
- A transfer that was open before the change can still be accepted. An allocation made before it can
  no longer settle.
- Each move also needs the participant of the item's owner, if the owner signs the item. If it is
  down, move the other items first.
- **The old operators must still be active**, also while you move the items. Replace an operator
  before it leaves. Nobody can replace one that is gone.

A new operator puts its signature on contracts that it did not see being created. It relies on the
old operators for that, so it should trust that at least one of them is independent of the registry.

A registry that has no operators adds its first ones with `NftRules_UpdateSettings`,
`NftCollection_ReplaceOperators` and `NftHolding_ReplaceOperators`. The registry and all the new
operators must authorize each of these in one submission together, after the new operators have
rejected any open `NftRulesProposal` of this registry that they approved. There is no proposal that
collects their approvals one after another, so it is easier to start with an operator. Nobody
independent vouched for the existing contracts, so the new operators must check each one before they
authorize it. A registry that has operators cannot go back to none.

## Limits

- **Up to about 114,000 ids in one enforced collection.** See
  [Choose how uniqueness is upheld](#choose-how-uniqueness-is-upheld).
- **No V1 allocations.** Holdings and transfers support V1 and V2 of the token standard. A venue
  that knows only V1 allocations cannot settle an item.
- **No paid soulbound issuance.** A soulbound item cannot be allocated, so its issuance cannot
  settle in one transaction with a payment. Take the payment first, or fork.
- **No enforced royalties.** An item can state one. Neither the profile nor the reference collects
  it.
- **No enforced expiry of an item.** An item can state an end date. Apps check it, or you revoke the
  item after it.
- **One burn policy** for the whole registry.
- **No iterated settlement**, the CIP-0112 feature that settles one allocation several times.

[implementing.md](implementing.md#what-the-reference-can-do-without-a-fork) says which of these a
recipe or a fork can change.
