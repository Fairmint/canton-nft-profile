# Wallets, apps, indexers and verifiers

How to find, show, accept, transfer, burn and verify items of the Canton NFT Profile
([CIP-0133](specification/cip-0133.md)).

An item is an ordinary holding of Token Standard V2 (CIP-0112) with amount `1.0`. A wallet that
supports Token Standard V2 can already hold it, accept it and send it. To support items well, add
four things:

1. Read the `Nft` view, and offer no transfer of a soulbound item.
2. Show the name and image from the holding's metadata.
3. Show what an offered item is before the user accepts it, above all whether it is revocable.
4. Check who signed a contract before you show or use it.

The requests below use the JSON Ledger API v2 of the user's own participant (the node that hosts the
user's party) and the HTTP API of the item's registry. `"<...>"` stands for a value that you fill
in, sometimes a whole object. To try them on a ledger on your own computer, follow
[deploying.md](deploying.md) first.

In TypeScript, the [NFT reader](../nft-reader/README.md) does the first two and checks the
registry's signature. It has no dependencies.

- [Names and ids](#names-and-ids)
- [Find a user's items](#find-a-users-items)
- [Show an item](#show-an-item)
- [Find and show an offer](#find-and-show-an-offer)
- [Accept, reject or withdraw](#accept-reject-or-withdraw)
- [Pre-approve a registry](#pre-approve-a-registry)
- [Transfer an item](#transfer-an-item)
- [Burn an item](#burn-an-item)
- [Pay for an item](#pay-for-an-item)
- [Sign for an app (CIP-0103)](#sign-for-an-app-cip-0103)
- [When a context is stale](#when-a-context-is-stale)
- [Safety checks](#safety-checks)
- [Verify an item that someone shows you](#verify-an-item-that-someone-shows-you)
- [Follow items in an index](#follow-items-in-an-index)
- [Example wallet](#example-wallet)

## Names and ids

A Daml interface is named `<package>:<module>:<name>`. In a request, `#` and the package name select
the interface. Responses name it by package id, a hash of the package's content.

| Interface             | Id in a request                                                                                        |
| --------------------- | ------------------------------------------------------------------------------------------------------ |
| `Nft`                 | `#fairmint-placeholder-splice-api-token-non-fungible-v1:Splice.Api.Token.NonFungible.V1:Nft`           |
| `Holding`             | `#splice-api-token-holding-v2:Splice.Api.Token.HoldingV2:Holding`                                      |
| `TransferInstruction` | `#splice-api-token-transfer-instruction-v2:Splice.Api.Token.TransferInstructionV2:TransferInstruction` |
| `TransferFactory`     | `#splice-api-token-transfer-instruction-v2:Splice.Api.Token.TransferInstructionV2:TransferFactory`     |

The package ids are in the [README](../README.md#packages-and-package-ids). Keep the id of `Nft` in
configuration. Splice is expected to publish this interface as `splice-api-token-non-fungible-v1`,
with the same module and name but another package id. A template can then implement both, and one
item can carry two `Nft` views.

An item's id is its `instrumentId`: the registry's party in `admin`, and an `id` of the form
`cip-133/id:nft/<collectionId>/<tokenId>`. A collection id has no `/`; a token id may have one, so
split at the first `/` after the prefix. Always compare both fields. Another registry can use the
same `id`.

## Find a user's items

Read the offset of the ledger's end, then the active contracts at that offset. Ask for the `Holding`
and `Nft` views in one request.

```http
GET /v2/state/ledger-end
```

```http
POST /v2/state/active-contracts

{
  "activeAtOffset": "<offset>",
  "eventFormat": {
    "filtersByParty": {
      "<alice>": {
        "cumulative": [
          {
            "identifierFilter": {
              "InterfaceFilter": {
                "value": {
                  "interfaceId": "#splice-api-token-holding-v2:Splice.Api.Token.HoldingV2:Holding",
                  "includeInterfaceView": true,
                  "includeCreatedEventBlob": false
                }
              }
            }
          },
          {
            "identifierFilter": {
              "InterfaceFilter": {
                "value": {
                  "interfaceId": "#fairmint-placeholder-splice-api-token-non-fungible-v1:Splice.Api.Token.NonFungible.V1:Nft",
                  "includeInterfaceView": true,
                  "includeCreatedEventBlob": false
                }
              }
            }
          }
        ]
      }
    },
    "verbose": true
  }
}
```

A contract that implements both interfaces comes back once, with both views. The parts of one entry
that matter:

```json
{
  "contractId": "<holding contract id>",
  "templateId": "<package id>:Nft.Profile.Reference:NftHolding",
  "packageName": "NftProfileReference-v01",
  "interfaceViews": [
    {
      "interfaceId": "<package id>:Splice.Api.Token.HoldingV2:Holding",
      "viewStatus": { "code": 0, "message": "", "details": [] },
      "viewValue": {
        "account": { "owner": "<alice>", "provider": null, "id": "" },
        "instrumentId": { "admin": "<gallery>", "id": "cip-133/id:nft/posters/1" },
        "amount": "1.0000000000",
        "lock": null,
        "meta": { "values": { "cip-133/nft-name": "Poster 1" } }
      }
    },
    {
      "interfaceId": "<package id>:Splice.Api.Token.NonFungible.V1:Nft",
      "viewStatus": { "code": 0, "message": "", "details": [] },
      "viewValue": {
        "mode": "NftMode_Transferable",
        "uniqueness": "NftUniqueness_Policy",
        "revocable": false,
        "supersedes": null
      }
    }
  ],
  "signatories": ["<gallery>", "<operator>", "<alice>"]
}
```

- Keep the entries whose `account.owner` is the user. A party can also see items as an account
  provider, a registry or an operator.
- A `lock` that is not `null` means that a transfer or a settlement is pending, unless its
  `expiresAt` has passed. Show the item as pending and offer no transfer.
- `null` fields at the end of a record can be missing. Treat a missing field as `null`.
- A package name that the participant does not know fails the whole request with
  `404 PACKAGE_NAMES_NOT_FOUND`. If that happens for the `Nft` interface, ask for `Holding` alone.
- The answer is limited: a participant refuses with `413` instead of leaving entries out. See
  [Limits](../reference-registry/README.md#limits) for the setting and for the paged endpoint of
  newer participants.

### Read the `Nft` view

Tell three cases apart. The third is not the same as the first.

| What you find                                                                                                                        | Treat the holding as                                        |
| ------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------- |
| No view of an `Nft` interface, and an id of another form                                                                             | An ordinary token                                           |
| One `Nft` view that you can decode, or several that decode to the same values                                                        | An item                                                     |
| An `Nft` view with a `viewStatus.code` other than `0`, a value you cannot decode, or two `Nft` views that decode to different values | An item with an unreadable view: show it, offer no transfer |

The ledger returns only the views that you ask for. If a holding's id starts with `cip-133/id:nft/`
but it has no `Nft` view, treat it as an item with an unreadable view: it can be soulbound. Once
Splice publishes its package, add that interface to the query as well, on participants that know it.

`readItem` of the [NFT reader](../nft-reader/README.md) applies these rules.

Find the view by module and name (`:Splice.Api.Token.NonFungible.V1:Nft`), not by package id alone.
Then an item that also carries the later Splice interface is still recognised.

`mode` is `NftMode_Transferable` or `NftMode_Soulbound` and never changes. The owner of a soulbound
item cannot transfer it or use it in a settlement. Offer only a burn. The ledger refuses a transfer
in any case, so a wallet that ignores the mode shows a button that always fails.

## Show an item

Everything to show is in the `Holding` view's `meta.values`:

1. **Name:** `cip-133/nft-name`. It is required.
2. **Image:** `cip-133/nft-image`. If it is missing, use the `image` field of the JSON document at
   `cip-133/nft-uri`. If both are missing, show the name alone.
3. **Description:** `cip-133/nft-description`.
4. **More attributes:** the document at `cip-133/nft-uri`, which should follow the ERC-721 metadata
   schema. If `cip-133/nft-content-hash` is set, it is the hash of that document's bytes, such as
   `sha256:` and 64 hex digits. Warn when it does not match.
5. **Collection:** `cip-133/nft-collection-name`, with the registry beside it. Two registries can
   use the same name, so group items by `instrumentId.admin` and the collection id in the instrument
   id, never by the name. `cip-133/nft-collection-uri` is a document in the ERC-7572 schema.
6. **Expiry:** `cip-133/nft-expires-at`, in UTC. Mark an item as expired from that time on. It is
   still the user's, and can still be transferred or burned. An app that relies on the item compares
   the value with the current time. The reader's `nftValidity` does this.
7. **Royalty:** `cip-133/nft-royalty-bps`, in hundredths of a percent, and
   `cip-133/nft-royalty-recipient`. Ignore both if one is missing or malformed. It is what the
   registry asks for, and a venue decides whether it pays. To pay, a venue can add a transfer leg to
   the same settlement.

8. **Final content:** `cip-133/nft-content-final` is `true` if the registry never changes the item's
   metadata again. Without it, the registry can.

Items issued before version 0.2.0 of the reference never have the keys of 5 to 8.

Keys under other prefixes are the registry's own, such as a seat count. Do not show the amount: it
is always 1.

The registry writes all of these values. Treat them as untrusted input. Escape the text, load only
URI schemes that you expect, and do not run scripts from an SVG image or a document. Loading a
remote image also tells its host the user's IP address.

The registry's server describes each instrument. A wallet needs it only for `decimals` (always `0`)
and `supportedApis`, so an item stays usable without it. Percent-encode the id, because it contains
`/`:

```http
GET /registry/metadata/v1/instruments/cip-133%2Fid%3Anft%2Fposters%2F1
```

`404 {"error":"instrument not found"}` can mean that the registry withholds the item. Show it from
its holding and treat `decimals` as `0`. Look items up by id, not in the registry's list: a registry
lists only the items that it wants to be found.

The registry's base URL is not in the holding. CIP-0056 describes
[how to discover it](https://github.com/canton-foundation/cips/blob/main/cip-0056/cip-0056.md#off-ledger-api-discovery-and-access);
otherwise it is configuration. Check that `adminId` in the answer of
`GET /registry/metadata/v1/info` is the item's `instrumentId.admin`.

## Find and show an offer

A mint offer and a transfer from another owner are both transfer instructions that wait for the
receiver. Ask for them as above, with this interface filter:

```json
{
  "interfaceId": "#splice-api-token-transfer-instruction-v2:Splice.Api.Token.TransferInstructionV2:TransferInstruction",
  "includeInterfaceView": true,
  "includeCreatedEventBlob": false
}
```

The parts of the view that matter:

```json
{
  "transfer": {
    "sender": { "owner": null, "provider": null, "id": "cip-112/mint" },
    "receiver": { "owner": "<alice>", "provider": null, "id": "" },
    "amount": "1.0000000000",
    "instrumentId": { "admin": "<gallery>", "id": "cip-133/id:nft/posters/1" },
    "requestedAt": "2026-12-01T09:00:00Z",
    "executeBefore": "2026-12-02T09:00:00Z",
    "inputHoldingCids": [],
    "meta": { "values": { "splice.lfdecentralizedtrust.org/reason": "Launch" } }
  },
  "availableActions": [
    [{ "tag": "TIA_Accept", "value": {} }, [["<alice>"]]],
    [{ "tag": "TIA_Reject", "value": {} }, [["<alice>"]]],
    [{ "tag": "TIA_Withdraw", "value": {} }, [["<gallery>"]]]
  ],
  "meta": {
    "values": {
      "cip-133/nft-name": "Poster 1",
      "cip-133/nft-mode": "transferable",
      "cip-133/nft-revocable": "false"
    }
  }
}
```

- The sender account `cip-112/mint`, with no owner, marks a mint offer.
- `availableActions` lists, for each action, the groups of parties that can take it together. Offer
  an action when the user's party alone is one of the groups. An account with a provider needs both
  parties.
- After `executeBefore` the receiver can no longer accept, and the item is free again. The receiver
  can still reject and the sender can still withdraw, which ends the instruction. Both fail while a
  participant that sees the instruction has not vetted the package, so do not count on them: use a
  short `executeBefore`.
- The view's `meta` shows what is offered: all of the item's own `meta`, with `cip-133/nft-mode` and
  `cip-133/nft-revocable`. Another registry may not set them. Then look for the terms in the
  contract's own fields, or tell the user that they are unknown. `readNftOfferTerms` in `nft-reader`
  reads them.
- `transfer.meta` is the sender's text. It does not describe the item.

If the offer shows no item at all, advise the user to decline. An outdated version of the reference
shows none.

Before the user accepts, say so if the item is revocable (the registry can take it back without the
owner) or soulbound (the owner can never pass it on). A missing `revocable` means that the registry
makes no claim.

## Accept, reject or withdraw

Accepting takes two requests. First ask the registry for the **choice context**: data the choice
needs, and **disclosed contracts**, which are contracts that the user's participant does not have.

```http
POST /registry/transfer-instruction/v2/<instruction contract id>/choice-contexts/accept

{ "excludeDebugFields": true }
```

```json
{
  "choiceContextData": {
    "values": {
      "nft-profile-reference/rules": { "tag": "AV_ContractId", "value": "<rules contract id>" }
    }
  },
  "disclosedContracts": [
    {
      "templateId": "<package id>:Nft.Profile.Reference:NftRules",
      "contractId": "<rules contract id>",
      "createdEventBlob": "<blob>",
      "synchronizerId": "<synchronizer id>"
    }
  ]
}
```

Then submit the choice to the user's participant. Pass `choiceContextData` as `extraArgs.context`
and `disclosedContracts` as they are:

```http
POST /v2/commands/submit-and-wait-for-transaction

{
  "commands": {
    "commandId": "<a new id for this action>",
    "userId": "<ledger user>",
    "actAs": ["<alice>"],
    "commands": [
      {
        "ExerciseCommand": {
          "templateId": "#splice-api-token-transfer-instruction-v2:Splice.Api.Token.TransferInstructionV2:TransferInstruction",
          "contractId": "<instruction contract id>",
          "choice": "TransferInstruction_Accept",
          "choiceArgument": {
            "actors": ["<alice>"],
            "extraArgs": { "context": "<choiceContextData>", "meta": { "values": {} } }
          }
        }
      }
    ],
    "disclosedContracts": "<disclosedContracts>"
  }
}
```

The item is now a holding of the user. To reject an offer, use `choice-contexts/reject` and
`TransferInstruction_Reject`. To take back a transfer that the user sent, use
`choice-contexts/withdraw` and `TransferInstruction_Withdraw`.

A wallet that signs outside the participant sends the same commands to
`POST /v2/interactive-submission/prepare` first. The reference's own time checks hold until the
deadline in the transfer, not only near the time of preparation. The network has limits of its own,
and a prepared transaction fails once a contract that it uses is archived.

## Pre-approve a registry

A user can agree in advance that a registry's items arrive without an accept step. The token
standard leaves this contract to each registry. The reference has `NftPreapproval`:

```json
{
  "CreateCommand": {
    "templateId": "#NftProfileReference-v01:Nft.Profile.Reference:NftPreapproval",
    "createArguments": {
      "admin": "<gallery>",
      "account": { "owner": "<alice>", "provider": null, "id": "" },
      "operators": ["<operator>"],
      "collectionIds": ["posters"],
      "coversTransfers": false,
      "expiresAt": null
    }
  }
}
```

Submit it as the account's owner, and its provider if it has one.
[issuing.md](issuing.md#pre-approval) explains the fields.

**Check the package.** Use this template only for a registry whose items come from
`NftProfileReference-v01`; for any other registry it has no effect. The user's participant needs
version 0.1.0 or later. Check the package before the user signs. Once the pre-approval is created it
is too late: the registry can already use it. `#NftProfileReference-v01` alone lets the participant
choose the version, so:

- put the package id from the [README](../README.md#packages-and-package-ids) in the submission's
  `packageIdSelectionPreference`, which also applies to `prepare`
- if the user signs outside the participant, require that the prepared transaction creates the
  pre-approval from that package id.

This fixes the version that creates the pre-approval, not the version that uses it later. Once the
user's participant vets a later version of the package, the registry can run that version's code
with the user's authority. So review a new version before it is vetted, also one that comes inside
another app's DAR, and end the pre-approval first if you do not trust it. See
[A pre-approval and later versions](../TRUST-BOUNDARY.md#a-pre-approval-and-later-versions).

If a registry has its own pre-approval template, review its code first: it runs with the user's
authority.

List the user's pre-approvals with a filter on this template, so that the user can end one. To end
it, exercise `NftPreapproval_Cancel` with `party` set to the user. Neither step needs the registry's
server. Items that have arrived stay.

The user sees no offer for these items, so the checks that a wallet makes before it accepts move to
this step:

- **Name the operators.** Set `operators` to the ones the user trusts, from a source other than the
  registry's server. With `null`, the registry alone can deliver an item that no operator signed,
  even a copy of an id that it has already issued. An empty list is not a limit to trusted
  operators: it covers only items that no operator signed.
- **Say what the user agrees to:** any item of the named collections, soulbound and revocable ones
  too. With `collectionIds` set to `null`, that is every collection, also later ones. Say whether it
  covers transfers from other holders (`coversTransfers`), and when it ends (`expiresAt`). Nothing
  limits how many items arrive, and the user may be unable to remove a soulbound one.
- **Show the open offers first.** The registry can also use it to accept an offer that is already
  open, and an open transfer if it covers transfers. Let the user reject the unwanted ones before.
- **Say who sees it:** the registry. When it is used, also the registry's operators and the sender.
- **Check the signatories** of each item that arrives, as of any other item (see
  [Safety checks](#safety-checks)).
- **Ask again after the registry changes its operators**, if the pre-approval names operators. The
  old one then fits no new item: a transfer becomes an offer, and the ledger refuses a mint that
  still names it. The registry must send an offer instead. One with `operators` set to `null` goes
  on working.

## Transfer an item

Build the transfer. `inputHoldingCids` names exactly one holding, and the amount is `1.0`.
`requestedAt` must not be in the future on the ledger's clock, so set it a minute back.

```json
{
  "sender": { "owner": "<alice>", "provider": null, "id": "" },
  "receiver": { "owner": "<bob>", "provider": null, "id": "" },
  "amount": "1.0",
  "instrumentId": { "admin": "<gallery>", "id": "cip-133/id:nft/posters/1" },
  "requestedAt": "<a minute ago>",
  "executeBefore": "<tomorrow>",
  "inputHoldingCids": ["<holding contract id>"],
  "meta": { "values": {} }
}
```

Keep `executeBefore` short. If the receiver does not accept, the item is certain to be free only
from then on.

Ask the registry for its transfer factory, the contract that carries out transfers:

```http
POST /registry/transfer-instruction/v2/transfer-factory

{
  "choiceArguments": {
    "transfer": "<transfer>",
    "actors": ["<alice>"],
    "extraArgs": { "context": { "values": {} }, "meta": { "values": {} } }
  },
  "excludeDebugFields": true
}
```

The answer holds `factoryId`, `transferKind` and `choiceContext`, which has the same two fields as
above. `transferKind` tells the user what will happen: `offer` means that the receiver must accept,
`direct` that the transfer completes at once, for example because the receiver has
[pre-approved](#pre-approve-a-registry) it, and `self` that it completes at once between two
accounts of the same owner. Submit it:

```http
POST /v2/commands/submit-and-wait-for-transaction

{
  "commands": {
    "commandId": "<a new id for this action>",
    "userId": "<ledger user>",
    "actAs": ["<alice>"],
    "commands": [
      {
        "ExerciseCommand": {
          "templateId": "#splice-api-token-transfer-instruction-v2:Splice.Api.Token.TransferInstructionV2:TransferFactory",
          "contractId": "<factoryId>",
          "choice": "TransferFactory_Transfer",
          "choiceArgument": {
            "transfer": "<transfer>",
            "actors": ["<alice>"],
            "extraArgs": { "context": "<choiceContextData>", "meta": { "values": {} } }
          }
        }
      }
    ],
    "disclosedContracts": "<disclosedContracts>"
  }
}
```

A `direct` transfer to a pre-approved receiver also needs the participant of that receiver to
confirm. If it is down, the transfer fails, and a new factory says `direct` again. To send an offer
instead, leave `nft-profile-reference/preapproval` out of the context's `values` and submit with the
same factory.

After an `offer` the item is still the sender's, as a new, locked holding with a new contract id.
The receiver finds the instruction and accepts it as above. Follow an item by its instrument id: its
contract id changes with every transfer, lock and content change.

A registry with other templates may let only some of its items use the transfer API. Its answer to
the factory request decides. Show the registry's `error` text when it refuses.

## Burn an item

A burn is a transfer to the token standard's burn account. Use the requests above, with this
receiver:

```json
{ "owner": null, "provider": null, "id": "cip-112/burn" }
```

It works for transferable and soulbound items, if the registry accepts burns. The reference
completes it at once. It refuses with
`400 {"error":"choiceArguments.transfer.receiver: this registry does not accept burns"}` if its
rules do not accept them. A burn cannot be undone and the registry never issues the id again, so ask
the user to confirm.

## Pay for an item

In a settlement against payment, the buyer makes two allocations: one that sends the payment, and
one that receives the item. The second is an `AllocationFactory_Allocate` with no input holding. It
names the item only by its instrument id. It does not say whether the item is revocable or
soulbound, or what its content is, and the buyer's participant sees neither the item nor the
seller's allocation. So before the user allocates the payment:

1. Get the item's current holding from the seller or the venue, as a created event with its blob,
   and [verify it](#verify-an-item-that-someone-shows-you).
2. Show the user the name and image from `holdingView`, and whether `nftView.revocable` is `true`.
   The mode and `revocable` of an item never change, but its content can, unless it is marked final.
3. Prefer a holding that the seller has already allocated: its `lock` is set. In the reference, the
   registry cannot change the content of a locked item, unless the lock has an `expiresAt` that has
   passed. The seller can still withdraw the allocation, let the registry change the content, and
   allocate again, and the user's own allocations then settle for the changed item. So check once
   more before the settlement, or prefer an allocation that is `committed` or an item whose content
   is final.
4. Set a settlement deadline on the user's allocations. Give each leg a random id: every participant
   in the settlement sees it.

The user also relies on the executor: the ledger does not stop it from settling the payment without
the item. Show who the executors are.

If the item is not locked yet and its content is not final, tell the user that the registry can
still change the content before the settlement.

## Sign for an app (CIP-0103)

An app in a browser has no participant of its own to submit to. It asks the user's wallet to sign,
through the dApp API of
[CIP-0103](https://github.com/canton-foundation/cips/blob/main/cip-0103/cip-0103.md). Every action
on this page works this way: the app builds the same command, and the wallet prepares, signs and
submits it.

| Step                         | Who            | How                                                                                          |
| ---------------------------- | -------------- | -------------------------------------------------------------------------------------------- |
| Connect, find the user       | App            | `connect`, then the `partyId` of `getPrimaryAccount`                                         |
| Read items and offers        | App            | `ledgerApi`, with the queries of this page                                                   |
| Get the context or factory   | App            | From the registry's server, just before the next step                                        |
| Ask for the signature        | App            | `prepareExecute`                                                                             |
| Check, show, sign and submit | Wallet or user | See [What the wallet checks](#what-the-wallet-checks)                                        |
| Learn the outcome            | App            | The `txChanged` event with the same `commandId`: `executed`, with an `updateId`, or `failed` |

### What the app sends

A read, here the end of the ledger. The query for items is a `post` to `/v2/state/active-contracts`,
with the request of [Find a user's items](#find-a-users-items) as `body`.

```json
{
  "method": "ledgerApi",
  "params": { "requestMethod": "get", "resource": "/v2/state/ledger-end" }
}
```

If the wallet is a server (`providerType` is `remote` in the answer of `status`), CIP-0103 has the
app read from the participant directly when the wallet gives it the address and token, in `network`
of the same answer.

Accepting an offer:

```json
{
  "method": "prepareExecute",
  "params": {
    "commandId": "<a new id for this action>",
    "actAs": ["<alice>"],
    "commands": [
      {
        "ExerciseCommand": {
          "templateId": "#splice-api-token-transfer-instruction-v2:Splice.Api.Token.TransferInstructionV2:TransferInstruction",
          "contractId": "<instruction contract id>",
          "choice": "TransferInstruction_Accept",
          "choiceArgument": {
            "actors": ["<alice>"],
            "extraArgs": { "context": "<choiceContextData>", "meta": { "values": {} } }
          }
        }
      }
    ],
    "disclosedContracts": "<disclosedContracts>"
  }
}
```

A transfer, a burn, a rejection, a withdrawal and a pre-approval differ only in `commands` and
`disclosedContracts`: take both from the request on this page. The rest is not the same as in a
request to the participant:

- `commands` is directly in `params`, and there is no `userId`. A wallet can refuse a field that it
  does not know. For the same reason, send only `templateId`, `contractId`, `createdEventBlob` and
  `synchronizerId` of each disclosed contract.
- For a pre-approval, set `packageIdSelectionPreference`, as in
  [Pre-approve a registry](#pre-approve-a-registry).
- The answer does not mean that the transaction is done. A wallet that is a server answers with a
  `userUrl`: open it, so that the user can approve there. Then wait for `txChanged`.
- Error `4001` means that the user refused. Do not ask again by yourself.
- After `failed`, read the item or offer again, and follow
  [When a context is stale](#when-a-context-is-stale). The user can take minutes to approve, and the
  context can go stale in that time.

An action that needs two parties, such as one of an account with a provider, needs both to authorize
one transaction. A wallet that signs for one of them cannot complete it alone.

### What the wallet checks

The commands, the context and the disclosed contracts come from the app, and the app can be hostile.
So the wallet prepares the transaction itself (`POST /v2/interactive-submission/prepare`) and
decides on the prepared transaction, not on what the app says about it:

- **What happens to the user's items.** Read the `Holding` contracts that the transaction creates
  and archives, by instrument id. Accepting an offer adds one item to the user's account. A transfer
  or a burn archives the one holding that it names, and a transfer that waits for its receiver
  creates it again, locked. Warn about any other holding of the user that the transaction archives.
- **What the user agrees to.** For an offer, show the item and its terms as in
  [Find and show an offer](#find-and-show-an-offer), from the instruction on the ledger. For a
  transfer, show the receiver and the deadline. For a burn, say that it cannot be undone.
- **Whose code runs.** Apply the [safety checks](#safety-checks) to every contract that the
  transaction uses, disclosed ones too. The signatories and template id of a disclosed contract are
  part of its blob, which the ledger checks. Do not use what stands beside the blob.
- **What it does not recognise.** Show it as unknown. A pre-approval is a contract that the user
  signs and that others use later, so show its fields too.

Compute the hash to sign from the prepared transaction. Do not take it from the participant's answer
unless you trust that participant.

### Prove who the user is

`signMessage` lets an app check that its user controls the party that owns an item, for example at a
door (see [Verify an item](#verify-an-item-that-someone-shows-you)):

1. Send a message that names your app and has a random value that you use once and that soon
   expires.
2. The wallet returns the signature, or answers with a `userUrl` and then sends it in an event.
3. Check the signature with the party's public key.
4. Check that the key is the party's. The wallet reports one in `publicKey`, but that alone proves
   nothing. The part of a party id after `::` is the fingerprint of the key that controls the
   party's namespace. For an Ed25519 key it is `1220` followed by the SHA-256, in hex, of the bytes
   `00 00 00 0c` and the 32 bytes of the key. A party can sign with another key than that one. Its
   signing keys are then in the network's topology.

CIP-0103 does not fix how a wallet encodes the message before it signs, so test with the wallets
that you support. A proof that does not depend on it: create a contract with a choice that only the
owner's party controls, and let the user exercise it through `prepareExecute`.

## When a context is stale

A registry replaces its rules contract when it declares a collection or changes its settings. A
context or factory fetched before that then names an archived contract, and the submission fails
with status `404` and a code such as `LOCAL_VERDICT_INACTIVE_CONTRACTS` or `CONTRACT_NOT_FOUND`.
Fetch the context just before you submit. On such an error:

1. Read the item or instruction again. If it is gone, somebody already moved, accepted or withdrew
   it: stop.
2. Fetch a new context or factory and submit once more, with a new command id.

## Safety checks

`Holding`, `Nft` and `TransferInstruction` are open interfaces. Anyone can write a template that
implements them, names a well-known registry, and makes the user's party an observer. So for each
contract:

- **Check the signatories.** `signatories` in the created event must contain `instrumentId.admin`.
  For a registry that you know, also require the operators it publishes. The ledger sets this field;
  a template cannot forge it.
- **Check the template.** For a registry that you know, compare the package id in `templateId` with
  the template ids it publishes. For the reference these are in the
  [README](../README.md#packages-and-package-ids).
- **Check the factory before you exercise it.** Its code runs with the user's authority. Its
  `templateId` must be one that you trust, and it must belong to the item's registry.
- **Use the disclosed contracts only from the registry's own server**, and do not base a decision on
  the `debug` fields, which nothing verifies.

[TRUST-BOUNDARY.md](../TRUST-BOUNDARY.md) says which rules the ledger enforces, what rests on the
registry and its operators, and what the registry server can get wrong.

## Verify an item that someone shows you

An owner can prove an item to a party that cannot see it. The owner sends the holding's created
event with its blob (`"includeCreatedEventBlob": true` in the query). The verifier exercises
`Nft_PublicFetch` with the blob as a disclosed contract:

```http
POST /v2/commands/submit-and-wait-for-transaction

{
  "commands": {
    "commandId": "<a new id for this action>",
    "userId": "<ledger user>",
    "actAs": ["<verifier>"],
    "commands": [
      {
        "ExerciseCommand": {
          "templateId": "#fairmint-placeholder-splice-api-token-non-fungible-v1:Splice.Api.Token.NonFungible.V1:Nft",
          "contractId": "<holding contract id>",
          "choice": "Nft_PublicFetch",
          "choiceArgument": { "actors": ["<verifier>"] }
        }
      }
    ],
    "disclosedContracts": [
      {
        "templateId": "<holding templateId>",
        "contractId": "<holding contract id>",
        "createdEventBlob": "<holding blob>",
        "synchronizerId": "<synchronizer id>"
      }
    ]
  },
  "transactionFormat": {
    "eventFormat": {
      "filtersByParty": {
        "<verifier>": {
          "cumulative": [
            { "identifierFilter": { "WildcardFilter": { "value": { "includeCreatedEventBlob": false } } } }
          ]
        }
      },
      "verbose": true
    },
    "transactionShape": "TRANSACTION_SHAPE_LEDGER_EFFECTS"
  }
}
```

The `ExercisedEvent` in the answer has an `exerciseResult` with `holdingView`, `nftView` and
`signatories`, computed by the ledger from the contract. Accept the item when:

- the registry you expect is `holdingView.instrumentId.admin` and is among the signatories, with
  every operator you require;
- the template id is one that the registry publishes;
- the amount is 1, the owner is set and the instrument id has the form above;
- the account's owner, and its provider if there is one, are among the signatories, if `revocable`
  is `false`.

[`src/evidence/public-fetch.ts`](../reference-registry/src/evidence/public-fetch.ts) makes all of
these checks but the second in TypeScript, and `publicFetchProblems` in `NftProfileUtils` in Daml.

**This proves who owns the item, not who is showing it.** Anyone who was ever sent the created event
can send it on. Before you let somebody in or grant something, make them prove that they are
`holdingView.account.owner`, for example by signing a fresh challenge with that party's key. See
[Prove who the user is](#prove-who-the-user-is).

If the item is revocable and you rely on that, also ask the registry whether it has revoked the
item. A revocation can be delayed (see
[Whose participants an action needs](../TRUST-BOUNDARY.md#whose-participants-an-action-needs)).

The verifier's participant needs the item's packages. The check fails if the contract is no longer
active, it needs the participants of the item's signatories to be online, and those signatories see
who checked.

## Follow items in an index

An index sees only what its party may see. There is no public feed of items or owners. Run the index
as the registry, an operator or an owner.

Start from the active contracts at one offset and continue with `POST /v2/updates` from that offset.
Key items by `(instrumentId.admin, instrumentId.id)`. The registry reports each created or archived
holding in exactly one `EventLog_HoldingsChange`, which tells you why it changed:

```http
POST /v2/updates

{
  "beginExclusive": "<offset>",
  "endInclusive": "<later offset>",
  "updateFormat": {
    "includeTransactions": {
      "transactionShape": "TRANSACTION_SHAPE_LEDGER_EFFECTS",
      "eventFormat": {
        "filtersByParty": {
          "<alice>": {
            "cumulative": [
              {
                "identifierFilter": {
                  "InterfaceFilter": {
                    "value": {
                      "interfaceId": "#splice-api-token-transfer-events-v2:Splice.Api.Token.TransferEventsV2:EventLog",
                      "includeInterfaceView": false,
                      "includeCreatedEventBlob": false
                    }
                  }
                }
              }
            ]
          }
        },
        "verbose": true
      }
    }
  }
}
```

Each `ExercisedEvent` with choice `EventLog_HoldingsChange` has a `choiceArgument` with the account,
the holdings it lost (`inputHoldingCids`) and gained (`outputHoldingCids`), and `transferLegSides`:

| `transferLegSides`                         | What happened                                                                   |
| ------------------------------------------ | ------------------------------------------------------------------------------- |
| Received from `cip-112/mint`               | The item was issued to this account                                             |
| Sent to, or received from, another account | The item moved                                                                  |
| Sent to `cip-112/burn`                     | The item was burned or revoked                                                  |
| Empty                                      | The item stayed: it was locked or unlocked, or its content or operators changed |

The reason, if there is one, is under `splice.lfdecentralizedtrust.org/reason` in the `meta` of a
transfer leg or of `extraArgs`. An event proves nothing by itself: anyone can write a template that
emits one. On the registry's own contract it is the registry's statement. Record a change only if
the holdings that the event names were created and archived in the same transaction.

## Example wallet

[`reference-registry/wallets/da-wallet-sdk`](../reference-registry/wallets/da-wallet-sdk/README.md)
finds, accepts and transfers items with Digital Asset's wallet SDK instead of direct requests. The
`Wallet` class in
[`reference-registry/src/evidence/runner.ts`](../reference-registry/src/evidence/runner.ts) makes
the same requests with `fetch` alone.
