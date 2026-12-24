# Trust boundary

This document says which rules of the reference implementation the ledger enforces, which only the
reference registry server upholds, and which rest on trust in the registry and its operators. It
also says what a wallet and a verifier must check for themselves.

It describes version 0.2.1 of `NftProfileReference-v01` and `NftProfileUtils-v01`, the interface
package `fairmint-placeholder-splice-api-token-non-fungible-v1` 0.0.1, and the server in
[`reference-registry/`](reference-registry/README.md). It adds no requirement to the profile
([CIP-0133](https://github.com/canton-foundation/cips/blob/main/cip-0133/cip-0133.md)). Each claim
names the template, choice or function that makes it true, so you can check it. The code is the
authority. This is a description of that code, not a warranty.

- [Summary](#summary)
- [Parties and terms](#parties-and-terms)
- [Who signs what](#who-signs-what)
- [Who may act](#who-may-act)
- [What the ledger enforces](#what-the-ledger-enforces)
- [Whose participants an action needs](#whose-participants-an-action-needs)
- [Changing the rules and the operators](#changing-the-rules-and-the-operators)
- [What only the registry server upholds](#what-only-the-registry-server-upholds)
- [Off-path creation](#off-path-creation)
- [Lookup by id](#lookup-by-id)
- [Listing](#listing)
- [Choice contexts and disclosed contracts](#choice-contexts-and-disclosed-contracts)
- [What a wallet and a verifier must trust](#what-a-wallet-and-a-verifier-must-trust)
- [Known limitations](#known-limitations)

## Summary

**The ledger enforces**, if at least one operator is independent of the registry and signs nothing
outside this package's choices:

- No item enters an account without the consent of the account's parties, given for the item or in
  advance (`NftPreapproval`).
- An item that is not revocable is also signed by its owner. Nobody can move, burn or revoke it
  without the owner, who may give this consent by opening a transfer.
- A soulbound item can only be burned, never transferred or allocated.
- An item moves whole. Both sides of its settlement leg settle in one transaction, or neither does.
- In a collection with enforced uniqueness, a token id is never issued twice.

**You trust the registry and its operators for** these:

- Revocable items. The registry can revoke them, and with the operators it can create one in any
  account.
- An item's content. The registry can replace the `meta` of any unlocked item.
- Uniqueness in a collection that does not enforce it on the ledger.
- Availability. Each transaction on an item uses the registry's rules contract, and the participants
  of the registry and the operators confirm it. If one of them is down, or the registry does not
  provide the contract, an item cannot move, whatever its mode.

**Other parties can also hold up an action.** The participant of an item's owner, of a transfer's
sender or receiver, or of an allocation's executors can do so for the contracts these parties sign
or see. See [Whose participants an action needs](#whose-participants-an-action-needs).

**The registry server proves nothing.** Its answers are statements of whoever runs it. A wrong
answer can hide an item or make a transaction fail. It cannot move an item, if the wallet checks the
factory it is given.

**What you check yourself:**

- A wallet checks the package id in `templateId`, and that the registry and the expected operators
  signed, before it shows an item as genuine or exercises a choice. A pre-approved item arrives
  without a choice of the wallet, so its pre-approval should name the operators.
- A verifier does the same through `Nft_PublicFetch`, with party ids it got independently.
- Before an operator approves a proposal for rules, it ends every other proposal of the registry
  that it approved, and then checks that the registry has no rules contract yet. It also checks
  every contract it is asked to take over.

## Parties and terms

- **The registry** (`admin`): the party in `NftRules.admin` and in `instrumentId.admin` of every
  item it issues.
- **The operators** (`operators`): parties that co-sign the rules, every uniqueness record, every
  instruction and every holding. The ledger cannot check that an operator is independent of the
  registry. It sees two parties, not who controls them.
- **The account's parties** (`accountParties`): an account's owner, and its provider if it has one.
  For the token standard's special accounts (mint and burn), which have no owner, that is the
  registry.
- **The executors** of a settlement: the parties its allocations name to settle it.
- **The registry server**: an off-ledger program that reads the ledger as the registry and answers
  the token standard's HTTP API. It is not a party.
- **Signatories** of a contract must authorize its creation and its archival. **Observers** see it.
- A **participant** is a Canton node. It hosts parties and confirms transactions for them.
- A **created-event blob** is a contract in the form its ledger hands out. Someone who has it can
  use the contract in a transaction as a **disclosed contract**, without being one of its
  stakeholders.

## Who signs what

All templates are in
[`NftProfileReference/daml/Nft/Profile/Reference.daml`](NftProfileReference/daml/Nft/Profile/Reference.daml).

| Template                    | Signatories                                                                                        | Observers                      |
| --------------------------- | -------------------------------------------------------------------------------------------------- | ------------------------------ |
| `NftRulesProposal`          | the registry, the operators that have approved                                                     | the proposed operators         |
| `NftRules`                  | the registry, the operators                                                                        |                                |
| `NftOperatorChangeProposal` | the registry, the old and new operators that have approved                                         | the other operators named      |
| `NftOperatorChange`         | the registry, the old operators, the new operators                                                 |                                |
| `NftCollection`             | the registry, the operators                                                                        |                                |
| `NftHolding`                | the registry, the operators, and the account's parties unless the item has `revocable = Some True` | the account's parties          |
| `NftTransferInstruction`    | the registry, the operators, the sender account's parties (the registry, for a mint offer)         | the receiver account's parties |
| `NftPreapproval`            | the receiving account's parties                                                                    | the registry                   |
| `NftAllocation`             | the registry, the operators, the authorizer account's parties                                      | the settlement's executors     |
| `NftAllocatedItem`          | the registry, the operators                                                                        | the sender account's parties   |
| `NftSettlementBatch`        | the registry, the operators                                                                        |                                |
| `NftRevokedLock`            | the registry, the operators                                                                        |                                |

`holdingCustodians` computes the signatories of `NftHolding`.

A transfer instruction shows its receiver the item before the receiver accepts, content included:
`mintItem` for a mint offer, `item` for a transfer.

## Who may act

| Choice                                                                      | Who                                                                        |
| --------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| `NftRulesProposal_Approve`, `NftRulesProposal_Reject`                       | any proposed operator                                                      |
| `NftRulesProposal_Withdraw`                                                 | the registry                                                               |
| `NftRules_DeclareCollection`, `NftRules_DeclareCollections`                 | the registry                                                               |
| `NftRules_OfferMint`, `NftRules_OfferMints`                                 | the registry                                                               |
| `NftRules_UpdateSettings`                                                   | the registry, every current operator and every new operator, together      |
| `NftOperatorChangeProposal_Approve`, `NftOperatorChangeProposal_Reject`     | any old or new operator it names                                           |
| `NftOperatorChangeProposal_Withdraw`                                        | the registry                                                               |
| `NftOperatorChange_ApplyToRules`, `_ApplyToCollections`, `_ApplyToHoldings` | the registry                                                               |
| `NftOperatorChange_Cancel`                                                  | any one signatory                                                          |
| `NftCollection_Reserve`, `NftCollection_ReserveAll`                         | the registry                                                               |
| `NftCollection_ReplaceOperators`, `NftHolding_ReplaceOperators`             | the registry, every operator that signs the contract, and every new one    |
| `NftHolding_Revoke`                                                         | the registry                                                               |
| `NftTransferInstruction_RevokeLockedItem`, `NftAllocation_RevokeLockedItem` | the registry                                                               |
| `NftRevokedLock_Close`                                                      | the registry                                                               |
| `NftHolding_UpdateContent`                                                  | the registry                                                               |
| `NftTransferInstruction_Expire`                                             | the registry                                                               |
| `TransferFactory_Transfer` (V2, and V1 through it)                          | the sender account's parties, and optionally the receiver account's        |
| `TransferInstruction_Accept`, `TransferInstruction_Reject`                  | the receiver account's parties                                             |
| `TransferInstruction_Withdraw`                                              | the sender account's parties (the registry, for a mint offer)              |
| `NftPreapproval_Accept`                                                     | the registry                                                               |
| `NftPreapproval_Cancel`                                                     | any one of the receiving account's parties                                 |
| `NftPreapproval_Dismiss`                                                    | the registry                                                               |
| `AllocationFactory_Allocate`                                                | the authorizer account's parties                                           |
| `SettlementFactory_SettleBatch`                                             | the settlement's executors                                                 |
| `Allocation_Settle`                                                         | the registry and the executors                                             |
| `Allocation_Withdraw`                                                       | the authorizer account's owner                                             |
| `Allocation_Cancel`                                                         | all the executors; the registry alone, once the settlement deadline passed |

The limits of each choice:

- **`NftRulesProposal_Approve`** collects the operators' signatures one by one. The last approval
  creates the rules, and the record of each collection with enforced uniqueness. Nobody can change a
  proposal's terms. An operator can reject also after it approved.
- **`NftRules_DeclareCollection(s)`** is refused for a collection already declared. For enforced
  uniqueness it creates the collection's `NftCollection`. It keeps `operators` and `burnsAccepted`.
- **`NftRules_OfferMint(s)`** requires a declared collection and an item that declares the
  collection's uniqueness. An item of an enforced collection reserves its token id through a record
  whose registry, operators and collection id match the rules. A batch that names an instrument id
  twice is refused, in any collection. An instrument id that contains the full party id of the
  receiving account's owner or provider is refused. The ledger finds no other personal data in an
  id: a name, an account number or an encoded party id passes.
- **`NftPreapproval_Accept`** accepts a mint offer or a pending transfer in the receiver's name. The
  instruction must be this registry's, under the operators of the rules it names, for exactly the
  pre-approved account, and in a covered collection. If the pre-approval names `operators`, they
  must be the same. A transfer needs `coversTransfers`. It is refused from `expiresAt` on. The rules
  and the transfer factory exercise it when they are given a pre-approval, in the transaction that
  creates the instruction. The registry can also exercise it directly for an offer or transfer that
  is still open. The registry cannot create, change or extend a pre-approval.
- **`NftCollection_Reserve(All)`** is refused for a token id the record already holds. The registry
  can also exercise it directly. That uses up token ids without issuing anything, and cannot weaken
  uniqueness.
- **`NftHolding_Revoke`** applies only to an item issued with `revocable = Some True`, and needs a
  reason. If it names the transfer or allocation that a locked item is locked for, that ends with
  the item. If it names none, only the item is archived, and an `NftRevokedLock` records that.
  `NftRevokedLock_Close` uses the record once, to end the transfer or allocation of exactly that
  item and release any other items of the allocation. It is refused if the item was not issued as
  revocable, so a false record cannot end the transfer or allocation of any other item. Before the
  lock's deadline it must name the transfer or allocation, which cannot end without it. Until the
  registry does, an allocation with a revoked item cannot be withdrawn, cancelled or settled. Its
  other items are free at its deadline.
- **`NftHolding_UpdateContent`** replaces `meta` and keeps the instrument id, account and `Nft`
  view. It needs a reason. It is refused while the holding is locked. A lock whose deadline has
  passed counts as unlocked (`isUnlocked`) and is dropped.
- **`TransferFactory_Transfer`** takes one unlocked input holding of amount `1.0`, under the rules'
  operators. The receiver is another account. A soulbound item may only go to the burn account. A
  burn needs `burnsAccepted`, and only the sender's parties may be its actors.
- **`TransferInstruction_Accept`** works only before `executeBefore`. Reject and withdraw have no
  deadline. Before `executeBefore` they return the item, unlocked, to its sender. From then on the
  item is already free, and they only end the instruction.
- **`NftTransferInstruction_Expire`** works from `executeBefore` on, so it never overlaps with
  accepting. It ends the instruction. For a mint offer it issues nothing.
- **`AllocationFactory_Allocate`** sends any number of items, each on its own leg. Each must be
  transferable, unlocked and under the rules' operators. The other side of each leg must be another
  regular account, so no leg mints or burns. Iterated settlement is not supported. The `createdAt`
  of an allocation is the time its authorizer gave. The ledger checks only that it is not in the
  future.
- **`SettlementFactory_SettleBatch`** accepts only this registry's `NftAllocation` contracts, under
  the rules' operators. Splice's `fetchAndValidateAllocations`, from the pinned
  `splice-token-standard-utils-2.0.0` DAR, first checks that every allocation names the batch's
  settlement and this registry, and that together they cover exactly the sides of the batch's
  transfer legs: none missing, none extra. A batch without a leg is refused.
- **`Allocation_Settle`** runs only inside `SettlementFactory_SettleBatch`, before the settlement
  deadline if there is one.
- **`Allocation_Withdraw`** is refused for a `committed` allocation until its deadline has passed.
  Withdraw and cancel unlock the sent items, unless their locks have already expired.

## What the ledger enforces

The rules below hold for contracts of this package signed by the registry and operators you trust,
with at least one operator independent of the registry. Without one, see
[No independent operator](#no-independent-operator).

- **Consent.** No choice of the package puts an item into an account whose parties did not consent:
  by accepting a mint offer or a transfer, by acting in a one-step transfer, by allocating the
  receiving side of a settlement, or in advance with an `NftPreapproval`. A pre-approval that does
  not fit refuses the mint or transfer that names it. It does not fall back to an offer.
- **A pre-approval runs only this package's code, in a version that the receiver's participants
  vet.** `NftPreapproval_Accept` has the receiver's authority, and the registry chooses its
  contracts. It fetches them as this package's `NftTransferInstruction` and `NftRules` first, so a
  contract of another template makes the transaction fail and cannot act as the receiver. A later
  version of this package is not another package: see
  [A pre-approval and later versions](#a-pre-approval-and-later-versions).
- **Custody follows `revocable`, fixed at issuance.** An item that is not revocable (`Some False` or
  `None`) is also signed by the account's parties. The ledger refuses any move, burn or revocation
  of it without them. A revocable item (`Some True`) is signed by the registry and its operators
  only.
- **What the registry can do to a holding without the owner.** Through the package's choices, four
  things, revocable or not unless stated:
  - revoke it, only if it is revocable;
  - replace its `meta` while it is unlocked (`NftHolding_UpdateContent`);
  - unlock it to its owner once the transfer it is locked for has lapsed, if that transfer was
    opened before 0.2.0 (`NftTransferInstruction_Expire`);
  - complete the transfer it is locked for, which its owner opened, if the receiver has pre-approved
    transfers (`NftPreapproval_Accept`).

  With every operator that signs the holding and every new one, it can also replace the holding's
  operators while it is unlocked. Mode, uniqueness, `revocable` and `supersedes` never change: every
  choice that recreates a holding copies its `nft` view.

- **Soulbound items do not move, and items move whole.** The transfer and allocation factories
  refuse anything else, and no other choice moves an item. A self-transfer is refused because in V2
  it is how a wallet splits or merges holdings.
- **An item moves only under the operators that signed it.** The factories refuse a holding whose
  operators differ from the rules'.
- **The receiver gets the item it was shown.** Accepting a transfer fails if the locked holding is
  not the `item` of the instruction. This holds for transfers and mint offers, not for a settlement:
  an allocation that receives an item (a receipt allocation) names only the instrument id. The
  ledger shows the buyer neither the item nor the seller's allocation, and the settlement delivers
  the item with the content it had when the seller allocated it. The registry can change the content
  until then. A buyer checks the item itself before it commits its payment (see
  [Pay for an item](docs/wallets.md#pay-for-an-item)).
- **Uniqueness.** A collection's uniqueness is declared once and never changes. In an enforced
  collection, `NftCollection` records every token id issued, and no id is issued twice through the
  rules, even after a burn, a revocation, or an offer that was rejected, withdrawn or expired.
- **Item legs settle whole.** Both NFT allocations of an item leg settle in one transaction or not
  at all. `SettlementFactory_SettleBatch` creates and archives an `NftSettlementBatch` in the same
  transaction, and no allocation settles without it. The package cannot require the payment leg,
  which lives in another registry. Delivery versus payment depends on the executor settling that
  registry's batch in the same transaction.
- **Choice contexts are untrusted input.** Each contract named in `extraArgs.context` or as
  `rulesCid` is fetched as this package's `NftRules` and checked to belong to the registry
  (`registryEventLog`). A contract of another template makes the transaction fail, so it cannot run
  its code with the instruction's authority. As an event log, any rules contract of the same
  registry is accepted, including one the registry created alone. Only replacing operators also
  compares the operators. Ending a mint offer without accepting it reads no rules.
- **Events.** Each holding that a choice creates or archives appears in exactly one
  `EventLog_HoldingsChange`. A transfer between two accounts emits two, one per account. The event
  is exercised on the factory itself, or on the rules that the context or `rulesCid` names, which
  may be rules the registry created alone. Splice's event helper skips an account with no owner, and
  every holding of this package has one. The registry can also exercise the event on its rules with
  anything it likes, so an event is its statement. The holdings created and archived in the same
  transaction are the evidence.
- **Deadlines, not the current time.** No choice of this package reads the current ledger time. It
  only compares the ledger time with a deadline. So these checks do not limit how long before
  submission a transaction may be prepared and signed, up to the deadline itself. Other limits of
  Canton still apply.

### Locks

| Item locked by                        | Until                                                                                                                                                              |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| a pending transfer                    | the receiver accepts or rejects, the registry accepts it with the receiver's pre-approval, the sender withdraws, or `executeBefore` passes                         |
| an allocation with a deadline         | it settles, is withdrawn or cancelled, or the deadline passes. A `committed` one cannot be withdrawn before the deadline                                           |
| an allocation without a deadline      | it settles, is withdrawn or cancelled                                                                                                                              |
| a `committed` one, without a deadline | the executors settle or cancel it. Neither the owner nor the registry can ever end it, except by revoking a revocable item. **A wallet warns before it signs one** |

- The lock's expiry in the holding view is the deadline. After it the item is free, the transfer or
  allocation can no longer complete, and ending it leaves the item as it is.
- `executeBefore` has no upper limit. A distant one can keep an item locked, and its content
  unchangeable, for as long as sender and receiver want.
- A transfer opened before 0.2.0 has a lock without expiry. Its item stays locked until the receiver
  rejects, the sender withdraws, or, from `executeBefore` on, the registry expires it.
- A lock with only a relative deadline counts as locked (`isUnlocked`).

### A pre-approval and later versions

A Daml upgrade applies to contracts that exist already. Once the participants of the receiving
account's parties vet a later version of `NftProfileReference-v01`, the registry can use that
version's code with a pre-approval that was signed under an earlier one. That code runs with the
receiver's authority, and it need not keep the limits above. The receiver signs nothing for this.

- **The protection is vetting.** While a participant that must confirm for the receiver has not
  vetted the later version, the ledger refuses to run it.
- **Uploading a DAR vets its packages by default,** and those include the packages it depends on. So
  the DAR of an unrelated app can bring in a later version of this one.
- **Pinning the package id when the pre-approval is created does not limit this.** It selects the
  version of that one submission only.
- **Operators do not prevent this.** The operators that a pre-approval names limit the items that
  this version delivers. A choice that a later version adds may need the registry alone, and then
  runs without them, whether or not their participants vet that version.

The same holds for an item. A later version can add a choice with which the registry alone ends an
item that is not revocable. The ledger refuses it until the participants of all the item's
signatories vet that version: those of the account's parties, and those of the operators if it has
any.

Whoever runs the receiver's participant should review each version before vetting it, as
[Canton's documentation](https://docs.canton.network/global-synchronizer/production-operations/validator-security.md#vetting-a-package-trusts-its-future-versions)
says. A receiver who does not trust a new version cancels the pre-approval before it is vetted.

### No independent operator

A registry with no operators keeps the `ensure` checks and the protection of the account's parties.
The ledger still refuses to create, move, burn or revoke an item that is not revocable without them.
A transfer from an owned account still needs the sender's parties, and an allocation from one the
authorizer's. The rest is lost. The registry alone can directly:

- create or archive a revocable item in any account;
- create a mint offer that skips the collection checks, or a second uniqueness record;
- create the settlement batch and allocated items that let it settle, with the executors, one side
  of an item leg.

Operators that the registry controls give no more protection than none.

## Whose participants an action needs

Canton confirms a transaction with the participants of the signatories of each contract that it
uses. It also requires that the participants of everyone who sees those contracts have vetted this
package. A participant can withdraw its vetting at any time. So an action needs more than the
parties that may request it:

| Action                                               | While this participant is offline, the action fails | While this participant has not vetted the package, the action fails |
| ---------------------------------------------------- | --------------------------------------------------- | ------------------------------------------------------------------- |
| Any action on an item                                | the registry's, an operator's                       | the registry's, an operator's, the owner's                          |
| Revoke an unlocked item                              |                                                     | the owner's                                                         |
| Revoke a locked item alone                           |                                                     | the owner's                                                         |
| Revoke a locked item with its transfer or allocation | the owner's                                         | the owner's, the receiver's or the executors'                       |
| Change the content of an item that is not revocable  | the owner's                                         | the owner's                                                         |
| Reject, withdraw or expire a transfer                | the sender's                                        | the sender's, the receiver's                                        |
| Withdraw or cancel an allocation                     | the authorizer's                                    | the authorizer's, the executors'                                    |
| Accept a transfer                                    | the sender's                                        | the sender's, the receiver's                                        |
| Settle                                               | that of each allocation's authorizer                | that of each allocation's authorizer, the executors'                |
| Issue or transfer with a pre-approval                | also the receiver's                                 | also the receiver's                                                 |

An account's provider counts like its owner. What follows from the table:

- **A revocable item is not always revocable at once.** While the participant of its owner has not
  vetted the package, no code can end the item. Until then the item still verifies. A verifier that
  relies on revocation also asks the registry which items it has revoked.
- **A deadline frees an item, a request may not.** If the receiver of a transfer or an executor of
  an allocation has withdrawn its vetting, the sender cannot withdraw. The item is free again at the
  deadline. An allocation without a deadline has none, so its item can stay locked. Wallets set a
  short `executeBefore`, and always a settlement deadline.

## Changing the rules and the operators

**Setting up.** `NftRulesProposal` creates the rules once every proposed operator has approved. The
ledger cannot tell an operator that the registry already has rules, with uniqueness records of their
own. So an operator checks that before it approves.

An approval has no deadline. It stays usable until its proposal ends, and the rules are created at
the last approval, not when the operator checked. An operator that has approved two open proposals
can therefore sign two rules contracts, each with its own uniqueness records, and an enforced token
id can then be issued under both. So before it approves, an operator does two things, in this order:

1. It ends every other open `NftRulesProposal` of this registry that it has approved, with
   `NftRulesProposal_Reject`.
2. It checks that no `NftRules` contract of this registry exists. The last approval of an earlier
   proposal may have come before the rejection.

An operator sees on the ledger only the rules that it signs. For any others it asks the registry.

Parties that can act in one submission may also create `NftRules` directly. Rules created directly
with an enforced collection already in `collections` get no record for it, and nothing can be issued
in that collection.

**Recreating.** Declaring collections and changing settings archive the rules contract and create a
new one. A factory id, choice context or prepared transaction that names the old contract then
fails. The client fetches a new context and tries again.

**Changing settings.** `NftRules_UpdateSettings` replaces the operators and `burnsAccepted`. The
declared collections stay. The registry cannot do it without every current operator, so it cannot
drop an independent one. Nobody becomes an operator without agreeing. A registry with operators
cannot go to none.

**Replacing operators.** Existing contracts keep the operators that signed them until each is moved:

1. Change the rules (`NftRules_UpdateSettings`).
2. Move the record of every enforced collection (`NftCollection_ReplaceOperators`). Until then,
   minting in that collection is refused.
3. Move every item (`NftHolding_ReplaceOperators`). Until then, its transfer, burn and allocation
   are refused. A locked item is refused until its transfer or allocation ends or its lock expires,
   and [Locks](#locks) says who can end them. Usually that is not the registry, so a holder can keep
   its own item from being moved for as long as it likes, with a distant deadline or none.

Before it signs, a new operator ends every `NftRulesProposal` of this registry that it has approved,
as in [setting up](#changing-the-rules-and-the-operators). Otherwise that proposal can still give
the registry a second rules contract with the same operators.

What happens to open contracts:

- A transfer or mint offer opened before the change can still be accepted, with the new rules in the
  context. The received item has the old operators and is moved afterwards.
- An allocation made before the change cannot settle. It is withdrawn or cancelled, and made again.
  Only its executors can end a `committed` one before its deadline.

The owner does not authorize the move of its item: instrument id, account, custody and content stay
the same. The move is reported as a change within the account, with the reason `operators replaced`.

Each of these choices needs the registry, the old and the new operators together.
`NftOperatorChangeProposal` collects those signatures once. Its last approval creates
`NftOperatorChange`, with which the registry alone does the three steps. It applies only to
contracts of the registry signed by exactly the old operators, and changes nothing but the
operators. It replaces the operators of the rules once. By approving:

- an old operator agrees to hand over every contract that these old operators sign, now or while the
  change exists, and
- a new operator agrees to sign those contracts without seeing them first. The old operators'
  signatures are its only evidence that they are genuine. So it approves only if it trusts at least
  one old operator to be independent of the registry.

The change stays in force until one of its signatories ends it with `NftOperatorChange_Cancel`. End
it, and let the old operators leave, when no `NftTransferInstruction` of the old operators is open
and no `NftHolding` of theirs is left. A mint offer of theirs that is still open is not an item yet,
but accepting it creates one under the old operators. After the change has ended, moving that item
needs their agreement again. The registry can withdraw such an offer at any time. End the change
also before the next change of operators.

**New operators vouch for what they sign.** After a move, their signature says that the contract was
created by this code, although they did not see that happen. They rely on the old operators, or
check each contract. What matters most is that a record is the collection's only one and holds every
id issued. If the registry had no operators before, nobody independent vouches for its existing
contracts. The registry could have made up any of them. So a first operator is added only with the
direct choices, one checked contract at a time, and not with `NftOperatorChangeProposal`.

**Operator availability is item availability.** Every transaction on an item needs the confirmation
of its operators' participants. While an operator's participant is down, the item cannot move, be
burned or change. An operator that leaves for good freezes every item it signs, because replacing it
needs its authority. Replace it while it is still active, and keep it until its last item has moved.
If a holder keeps an item locked, that may be never. Then the registry and the old operators agree
when to stop. An item left behind stays with the old operators and cannot be transferred, burned or
allocated under the new rules.

## What only the registry server upholds

The server is off-ledger. Nothing on the ledger records or checks the following, so another server,
or a changed one, can answer differently:

- **Listing and withholding.** Which items `listInstruments` returns (`LISTED_COLLECTIONS`), which
  collections it answers nothing for (`WITHHELD_COLLECTIONS`), and the identical `404` for an
  unknown id and a withheld one.
- **Instrument entries.** The server derives `name`, `symbol`, `totalSupply` and `supportedApis`
  from the contracts it reads. `decimals` is the constant `0`. `accountInputFieldsToShow` and
  `showAccountInputFields` are constants for a transferable item. `totalSupplyAsOf` is the server's
  clock time, not a ledger offset. A server with its own index (`RegistryOptions.instruments`)
  answers whatever that index holds.
- **Who gets the rules contract.** The rules reveal the operator party ids, `burnsAccepted` and
  every declared collection id. The transfer factory hands them to anyone who names an active
  holding of the registry with its instrument and account. The allocation factory hands them to
  anyone whose legs name items a lookup by id would find. So once any collection is listed, anyone
  who can reach the server can get them.
- **Which rules contract an answer names.** The factories for a transfer, for an allocation that
  sends an item and for a settlement need rules with exactly the operators of the item or
  allocations. If the registry has none, as for an item it has not moved after a change of
  operators, the server answers `400`. For the choice contexts of a transfer or allocation, and for
  a receipt allocation, the ledger accepts any rules of the registry. There the server picks the
  rules whose operators match the contract the request acts on, else `REGISTRY_OPERATORS`, else the
  only one, and answers `409` when several remain.
- **`transferKind`**, `direct`, `self` or `offer`: the server's prediction of what the ledger will
  do.
- **Whether a transfer uses the receiver's pre-approval.** The transfer factory looks for one that
  covers the transfer and names it in the context. If it names none, the transfer is an offer,
  unless the receiver authorizes it too. If it names one that does not fit, the ledger refuses the
  transfer.
- **Early refusals.** These give a clearer error, with status `400`. The ledger still decides.
  - The transfer factory refuses another registry's instrument, an input count other than one, an
    input that is not an active holding of the registry, an input that is not of the named
    instrument or the sender's account, a locked item, a burn the rules do not accept, a receiver
    that is neither a regular account nor the burn account, a soulbound item and a self-transfer. It
    leaves a lock that expires within a minute to the ledger.
  - The allocation factory refuses another registry's instrument, legs that name no item the server
    knows, more than one input, an input that no leg names and a soulbound input. It does not check
    the input's lock or account, or that the other side differs from the authorizer.
  - The settlement factory refuses allocations of mixed operator sets and an allocation named twice.
  - A request may name at most 100 allocations or items, and the allocations of a settlement may
    send at most 100 items together. The ledger has no such limit.
  - None checks actors, requested times or deadlines. So the server can return a factory for a
    transaction the ledger will refuse.
  - Refusing items of a withheld collection is server policy with no ledger counterpart.

The server authenticates no caller. An unlisted item's entry is protected only by its id, and the
other routes only by contract ids. The choice-context routes also disclose contracts the caller may
not otherwise see, to anyone who knows the instruction's or allocation's contract id:

- Accept, reject and withdraw of a transfer, and withdraw and cancel of an allocation, disclose the
  sender's locked `NftHolding` and the `NftAllocatedItem`, with their owner, `meta` and `Nft` view.
- The settlement factory discloses every named allocation's locked holding and allocated item.
- The transfer factory discloses the receiver's pre-approval, if it uses one, with its operators,
  collections and expiry. The caller must name an active holding and its account.

**The server assumes one synchronizer** (the Canton service that orders a contract's transactions).
For a contract it reads by id, it reports the synchronizer on which the contract was created. After
a reassignment to another one, that is wrong. It does not answer the token standard's `409` while a
contract is being reassigned.

## Off-path creation

The signatories of a Daml contract can create it together, directly, without exercising any choice.
Daml cannot prove which choice, if any, created a contract. So a contract of this package signed by
the right parties may come from code other than the package's choices (security consideration 1 of
[CIP-0133](https://github.com/canton-foundation/cips/blob/main/cip-0133/cip-0133.md)).

| Contract                                                              | Parties that must sign a direct creation                           |
| --------------------------------------------------------------------- | ------------------------------------------------------------------ |
| `NftRules`, `NftCollection`, `NftAllocatedItem`, `NftSettlementBatch` | the registry and every operator                                    |
| `NftHolding` with `revocable = Some True`                             | the registry and every operator, in any account, without the owner |
| `NftHolding` that is not revocable                                    | the registry, every operator and the account's parties             |
| `NftTransferInstruction` as a mint offer                              | the registry and every operator                                    |
| `NftTransferInstruction` as a transfer                                | the registry, every operator and the sender account's parties      |
| `NftAllocation`                                                       | the registry, every operator and the authorizer account's parties  |
| `NftOperatorChange`                                                   | the registry, every old and every new operator                     |

"Every operator" means the operators named in the contract. The list may be empty.

By approving the rules, the operators delegate issuance to the registry: after that they do not
approve each item. Consequences:

- **The registry alone can create contracts with no operators**, at any time: `NftRules` with
  `operators = []`, and items issued through it. A verifier that requires the operators' signatures
  rejects those items, and the operator-signed rules refuse to transfer or allocate them. The server
  lists them.
- **A second rules contract or uniqueness record with the same operators needs their signature.**
  Canton has no contract keys, so the ledger cannot prove that only one exists. The rules issue only
  through a record signed by their own registry and operators, so a record the registry creates
  alone is refused (`test_enforced_uniqueness_cannot_be_bypassed` in
  [`Test/daml/NftConformance/TestReference.daml`](Test/daml/NftConformance/TestReference.daml)).
- **A mint offer created directly bypasses the collection checks.** The `ensure` clause of
  `NftTransferInstruction` does not check that the item's collection is declared, its uniqueness or
  its reservation. Only `NftRules_OfferMint(s)` does. Accepting a directly created mint offer
  creates a holding that no uniqueness record covers.
- **A pre-approval that names no operators covers such contracts.** With `operators = None`, the
  registry alone can create rules and a mint offer that name no operators, and accept the offer for
  the receiver. The item then arrives without an operator's signature, in a collection that nobody
  checked. It can even carry the id of an issued item of an enforced collection. A pre-approval that
  names the operators refuses it (`test_preapproval_names_operators` in
  [`Test/daml/NftConformance/TestPreapproval.daml`](Test/daml/NftConformance/TestPreapproval.daml)).
  After a change of operators, the holder creates a new one.
- **`supersedes` is the registry's statement.** The ledger checks only that an item does not
  supersede itself (`nftViewProblems`). It may name any instrument, another registry's included.
- **Other templates.** `Holding`, `TransferInstruction` and `Nft` are open interfaces. Anyone can
  write a template whose views name a registry. Such a contract does not carry the registry's
  signature, which is why a wallet and a verifier always check it.
- **The conformance suite cannot detect off-path creation.** It runs an implementation's own choices
  (see the module header of
  [`NftProfileConformance/daml/Nft/Profile/Conformance.daml`](NftProfileConformance/daml/Nft/Profile/Conformance.daml)).

### Telling an on-path item from an off-path one

A **holder** knows whether it consented to each item. An item that is not revocable cannot appear
without the holder's authority. A revocable item can: the registry and its operators can create one
in any account. Any item the holder did not consent to receive (by accepting, by acting in a
one-step transfer, by allocating, or with a pre-approval) did not come through the package's
choices. A holder cannot tell whether a mint offer it accepted came from `NftRules_OfferMint` or was
created directly.

A **verifier** that has only the item checks it with `Nft_PublicFetch` on the disclosed contract
(profile CIP, section 9). The ledger reports the signatories. The holding view and the `Nft` view
come from the template's own code: for `NftHolding` they are its fields, but another template that
implements `Nft` computes them however it likes. `publicFetchProblems`
([`NftProfileUtils/daml/Nft/Profile/Utils.daml`](NftProfileUtils/daml/Nft/Profile/Utils.daml), and
[`reference-registry/src/evidence/public-fetch.ts`](reference-registry/src/evidence/public-fetch.ts)
in TypeScript) passes an item when:

- `instrumentId.admin` is the expected registry,
- every required party signed it,
- the account's parties signed it, if it declares `revocable = Some False`, and
- it is a conforming item: amount `1.0`, an owner, a conforming instrument id and valid `meta`.

The verifier sets the expected registry and the required parties itself (`EXPECTED_ADMIN_PARTY`,
`REQUIRED_SIGNATORIES`). The operators' party ids appear in the rules contract the registry server
discloses, so the verifier confirms them out of band. If the required parties come from a reviewer
pack, the pack decides what passes: `parseReviewerPack` accepts an empty `requiredSignatories`,
which reduces the check to "the registry signed it".

`Nft_PublicFetch` is an interface choice, so the views are only as good as the template.
`verifyReviewerPack` therefore accepts an item only if its `templateId` is
`Nft.Profile.Reference:NftHolding` of an accepted package, and the participant checks the
created-event blob against that template id when it is disclosed. It checks every item's template
before the first submission and submits nothing unless all of them, and the pack's other claims,
pass. By default the accepted package is the one `Nft_PublicFetch` is pinned to: the newest
reference version vetted for the verifier and every signatory the pack claims for its items, on the
items' synchronizer. Those signatories are the parties that confirm the fetch (the registry, all its
operators and, for an item that is not revocable, the account's parties); the required signatories
are policy and do not change which version is pinned. A pack that understates the signatories can
only get the fetch refused: the verifier fails an item whose signatories the ledger reports
otherwise. `ACCEPTED_PACKAGE_IDS` replaces the list, to accept items created by other versions; the
pinned package still computes their views. A verifier that does not use `verifyReviewerPack` checks
the template itself.

The `Nft` interface the choice is exercised through is pinned too, to exactly the build the
reference package data-depends on (`NFT_INTERFACE_VERSION` and `NFT_INTERFACE_PACKAGE_ID`). A Daml
interface is identified by its package id and cannot be upgraded, so the reference templates
implement the interface of that one package, and `verifyReviewerPack` refuses a participant that
would run another. A pack's items must all be on one synchronizer: `verifyReviewerPack` refuses a
pack that spans several before submitting anything, asks for the package versions vetted on that
synchronizer, refuses an answer for another one, and submits every `Nft_PublicFetch` there, so the
versions it checked are the ones that run.

`publicFetchProblems` does not check the following. A verifier adds these checks itself:

- **Who is presenting it.** Anyone who was ever sent the created event can present it again. An app
  that grants something to the holder also makes the presenter prove that it is `account.owner`, for
  example by signing a fresh challenge.
- **Custody without a claim.** An item with `revocable = None` says nothing about custody. The
  signatories show whether its owner signed it.
- **The collection.** Every item issued through `NftRules_OfferMint` belongs to a collection
  declared in the rules (`NftRules.collections`) and declares that collection's uniqueness.
  `NftHolding`'s own `ensure` clause does not check this, so a holding created directly need not.
  The disclosed rules contract lists every declared collection.
- **The pack's claims.** `parseReviewerPack` requires every item's `owner`, its `signatories`, a
  `label` of `transferable` or `soulbound`, and the `mode` that label stands for.
  `verifyReviewerPack` checks the label against the mode again before submitting (a caller need not
  use `parseReviewerPack`), and compares the mode, the owner and the signatories with what the
  ledger reports. It does not compare the lock or `revocable`.

None of these checks tells an on-path holding from one the registry and its operators created
directly. The same parties sign both. That is the trust in them.

Verification is not private. `verifyReviewerPack` submits `Nft_PublicFetch` as a real, nonconsuming
exercise. Under the Daml ledger model the contract's signatories are informees of it, and in Canton
they confirm it. So the registry, the operators and, for an item that is not revocable, the owner
learn that the verifier party checked the item, and when. Their participants can also stall or block
a verification by not confirming.

## Lookup by id

An item's instrument id is `{ admin, id }`, where `id` is `cip-133/id:nft/<collectionId>/<tokenId>`
(`nftInstrumentIdText`, `parseNftInstrumentIdText`). A collection id is non-empty and has no `/`. A
token id is non-empty and may contain `/`. The registry assigns the id.

**What the ledger enforces for an item of this package:**

- `instrumentId.admin` is the contract's `admin`, which signed it (`holdingProblems`).
- The id has the conforming form (`nftHoldingProblems`).
- In an enforced collection, the id is never issued twice through the rules.

**What it does not enforce:**

- The CIP forbids two active holdings of one instrument, and any reissue, in every collection. The
  ledger enforces that only for `NftUniqueness_Enforced`. Under `NftUniqueness_Policy` it is an
  undertaking of the registry. An item with no `uniqueness` does not say how the registry upholds
  it. In such a collection, `NftRules_OfferMint` accepts an id that is already held. (The comment on
  `NftUniqueness_Enforced` in the interface package describes the rule more loosely. The CIP
  counts.)
- The record binds issuance through the rules only. A holding created directly, accepted from a
  directly created mint offer, or issued through a second record, is not checked against it.
- An instrument id is not a contract id. Every transfer, lock, unlock, content change and operator
  change archives the holding and creates a new contract with the same instrument id. A
  created-event blob stops verifying once its contract is archived, because only an active contract
  can be disclosed.

**What the server answers.** `GET /registry/metadata/v1/instruments/{instrumentId}` takes the id
text alone, with no admin:

- It answers for any item the registry holds or has in an open mint offer, listed or not, unless its
  collection is withheld. A mint offer past `executeBefore` stays visible, with `totalSupply` `0`,
  until somebody ends it.
- An unknown id, a malformed id, a burned or revoked item and a withheld item all get the same
  `404 {"error":"instrument not found"}`.
- Another registry's id gets a `404` only when this registry has no item with the same id text. If
  it has one, the server answers for its own item. So a wallet asks the server whose
  `/registry/metadata/v1/info` `adminId` equals the holding's `instrumentId.admin`. That `adminId`
  is itself only the server's statement.

The answer is not evidence that the item exists or who holds it. That evidence is the holding,
checked as above. Token ids of unlisted items should be unguessable, since only the id protects the
entry. A registry that must do better checks the caller first (see
[Restrict lookups](reference-registry/README.md#restrict-lookups)).

## Listing

`GET /registry/metadata/v1/instruments` returns the items of the collections in `LISTED_COLLECTIONS`
that are not withheld, ordered by id, in pages of at most 200 (25 by default). The default lists
none. `*` lists every collection that is not withheld, also ones declared later, so a new collection
is public as soon as it has an item. The server builds the answer from the registry's active
`NftHolding` contracts and the `mintItem` of its open mint offers. `totalSupply` is `1` for a held
item and `0` for an offered one.

What a listing can omit or misreport:

- **Unlisted items.** An unlisted item is hidden from enumeration only. Its stakeholders can share
  its created-event blob with anyone, who can then use it as a disclosed contract.
- **Nothing hides collection ids.** Every factory and choice context discloses the rules contract,
  and `NftRules.collections` names every declared collection, withheld and unlisted ones included.
- **Large registries.** The server reads the ledger page by page where the participant's Ledger JSON
  API has a `POST` page endpoint. Canton 3.5 and older have none. There, once the registry has more
  `NftHolding` or more `NftTransferInstruction` contracts than the participant's
  `http-list-max-elements-limit` (200 by default), the listing, every lookup by id and the
  allocation factory answer `500`. See [Limits](reference-registry/README.md#limits) for the setting
  and for using your own index.
- **Shared ids.** The server keeps one entry per instrument id. Two active holdings with one id show
  as one entry with `totalSupply` `1`, so a collection without enforced uniqueness can under-report
  its supply. Which holding's content is shown depends on the order of the ledger's answer.
- **Operators and package versions.** The server selects contracts by template, package name
  (`NftProfileReference-v01`, or `REGISTRY_PACKAGE_NAME`) and `admin`. It does not compare
  operators, so it also lists an item signed by the registry alone. It matches every version of the
  package that the registry's participant knows.
- **A server that answers wrongly.** Whoever runs the server can add, drop or change entries.

A wallet does not need the listing to show its own items. It reads its holdings through its own
participant's Ledger API. Since the interfaces are open, anyone can create a contract whose view
names this registry and a real instrument id, with the wallet's party as an observer, and an
interface filter returns it. So for each holding or instruction a wallet checks:

- the `templateId`, including the package id, and
- that the registry and its operators signed it.

The evidence wallet in `runEvidence` does neither, so do not copy it for that: `holdingOf` and
`instructionOf` select by instrument id, owner and lock only.

## Choice contexts and disclosed contracts

For each step, the server returns a factory id, a choice context and the contracts to disclose. What
each route returns is in
[`reference-registry/README.md`](reference-registry/README.md#choice-contexts-and-disclosed-contracts).

- A wrong or stale context does no harm on the ledger. The package checks every contract it reads
  from it, and the transaction fails.
- A wallet exercises interface choices with its own parties as actors. Any template can implement
  these interfaces, and the choice then runs that template's code with the actors' authority. Before
  submitting, check the contract's `templateId`, including the package id. For a factory, that is
  `Nft.Profile.Reference:NftRules` of the released package. Then read its `admin` from the contract
  itself (its created-event blob), not from `debugPayload`. The evidence wallet submits the factory
  the server returns without checking its `templateId`.
- The ledger uses each disclosed contract's `createdEventBlob`. The `debugPayload`,
  `debugPackageName` and `debugCreatedAt` fields are the server's copy, for reading only. Nothing in
  this code checks them against the blob.
- Before accepting, read the `NftTransferInstruction` the receiver observes on its own participant.
  Its `mintItem` (a mint offer) or `item` (a transfer) shows the item's mode, uniqueness,
  `revocable` and content. An item with `revocable = Some True` is in the registry's custody.
- A wallet that knows only the token-standard interfaces finds part of that in the instruction
  view's `meta`: the item's `cip-133/nft-*` keys, `cip-133/nft-mode` (`transferable` or `soulbound`)
  and `cip-133/nft-revocable` (`true` or `false`, absent if the item makes no claim). The last two
  describe an offer and are never set on an item. If the mode is absent, the wallet knows nothing
  about it. The view comes from the template's code, so it is only as good as the `templateId`
  check.

## What a wallet and a verifier must trust

| Who                                        | Trusted for                                                                      | Not trusted for                                                                                                 |
| ------------------------------------------ | -------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| The registry party                         | Revocable items, with its operators. Content. Ids. `supersedes` claims. Listing. | Moving or burning an item that is not revocable. Changing an issued item's `nft` view. Issuing without consent. |
| The operators                              | Never signing a contract of the package outside its choices. Being available.    | Acting alone. They can only end a proposal or an operator change.                                               |
| The registry server and its URL            | Metadata, factories and contexts. Listing, lookups and their privacy.            | Anything the ledger checks: soulbound refusal, consent, custody, settlement.                                    |
| The registry's participant                 | Hosting the registry party.                                                      | A holder's or verifier's own reads.                                                                             |
| The wallet's or verifier's own participant | Its reads of the ledger. Vetting the package versions the wallet relies on.      | Anything beyond its own reads.                                                                                  |
| The source of the party ids                | Telling the verifier which registry and operators to expect.                     | Nothing, if the verifier sets `EXPECTED_ADMIN_PARTY` and `REQUIRED_SIGNATORIES` itself.                         |

The server reads through the registry's participant as the registry, and sees every contract of the
package that the registry signed. Give it a token with `readAs` only: it submits nothing.

A wallet and a verifier need not trust other holders, the server's debug fields, or a listing.

## Known limitations

- Daml cannot prove which choice created a contract, that an operator is independent, or that a
  registry has only one rules contract or one record per collection. The registry alone can always
  issue under rules with no operators ([Off-path creation](#off-path-creation)).
- Uniqueness holds on the ledger only in an enforced collection, and only for issuance through the
  rules ([Lookup by id](#lookup-by-id)).
- An item with `cip-133/nft-content-final` keeps its `meta`: `NftHolding_UpdateContent` refuses
  every change. Version 0.1.0 refuses to use an item with this key at all. The signatories of an
  item can still replace it outside the choices ([Off-path creation](#off-path-creation)). Content
  at a URI in `meta` is off-ledger, and `cip-133/nft-content-hash` covers its bytes only when the
  registry sets it.
- An expiry (`cip-133/nft-expires-at`) and a royalty (`cip-133/nft-royalty-*`) are content. The
  ledger checks only their format, in `nftMetaProblems`. No choice refuses an expired item or a
  transfer that pays no royalty, and the registry can change both on an unlocked item without its
  owner, unless its content is final.
- A collection name is not unique. Only the registry party and the collection id in the instrument
  id identify a collection.
- An operator that is gone for good cannot be replaced, and its items are frozen
  ([Changing the rules and the operators](#changing-the-rules-and-the-operators)).
- A `committed` allocation without a deadline locks its items for as long as its executors want
  ([Locks](#locks)).
- The participants of an item's owner and of its counterparties can hold up a revocation, a
  withdrawal or a content change
  ([Whose participants an action needs](#whose-participants-an-action-needs)).
- The record of an enforced collection holds every id and is part of each transaction that issues,
  so the size limit of a transaction limits the collection
  ([issuing.md](docs/issuing.md#choose-how-uniqueness-is-upheld)).
- Anyone who has received the rules contract can create allocations that receive items, also items
  that do not exist. The registry and the operators sign them. They move nothing, but they take up
  storage. The registry can cancel one after its deadline. Limit requests at your server.
- A settlement batch shows its contract ids and leg ids to every participant in it, but no parties,
  items or prices. Use random leg ids, and settle unrelated trades in separate batches.
- A verification with `Nft_PublicFetch` holds only while the contract is active, and is visible to
  the item's signatories.
- The server authenticates no caller and assumes one synchronizer. On a participant without paging
  it fails for a large registry unless the participant's limit is raised
  ([What only the registry server upholds](#what-only-the-registry-server-upholds),
  [Listing](#listing)).
- A later version of the package can add or change choices, and the server serves contracts of every
  version its participant knows. A wallet or verifier that relies on these rules checks the package
  id in `templateId`. For a pre-approval that check is not enough
  ([A pre-approval and later versions](#a-pre-approval-and-later-versions)).
- Not supported: iterated settlement, allocations through CIP-0056 (V1), and minting or burning in a
  settlement leg. To sell a new item, the registry issues it to its own account and allocates it
  from there. A soulbound item cannot be sold that way.
