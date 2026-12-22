# Implement or extend the profile

For developers who want items that behave differently from the reference implementation, or who
already have a token template and want it to be a conforming item.

- [Choose a route](#choose-a-route)
- [What the reference can do without a fork](#what-the-reference-can-do-without-a-fork)
- [Fork the reference](#fork-the-reference)
- [Write your own templates](#write-your-own-templates)
- [Run the conformance suite](#run-the-conformance-suite)
- [Before you publish](#before-you-publish)

## Choose a route

| Your situation                                                                                                                          | Route                                                                    |
| --------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| Art, tickets, badges, certificates, licences or game items with your own attributes                                                     | Use `NftProfileReference` as it is. See [issuing.md](issuing.md)         |
| The same, with your own rules about who may issue, claim or buy                                                                         | Use it as it is, and put your rules in a separate template that calls it |
| A change to what the reference itself allows, such as a freeze of the content                                                           | Fork it                                                                  |
| An asset that already has its own template and fields, or rules that differ widely, such as a certificate that is also a register entry | Write your own templates on the interfaces and `NftProfileUtils`         |

The more you change, the more you prove yourself. The reference's users can read one published trust
document and check one package id. Users of a fork or of your own templates must review yours.

## What the reference can do without a fork

| Need                                                            | How                                                                                                                                                                                                                                                                                         |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Your own attributes, such as a seat or a rarity                 | **Supported.** Metadata keys under your own DNS prefix, such as `example.com/seat`                                                                                                                                                                                                          |
| Sale against payment, by the issuer or an owner                 | **Supported.** Token-standard allocations. See [issuing.md](issuing.md#sell-an-item)                                                                                                                                                                                                        |
| Sale of a bundle                                                | **Supported.** One allocation per item sent, all settled in one batch                                                                                                                                                                                                                       |
| Airdrop                                                         | **Supported.** A mint offer to each receiver, who must accept it                                                                                                                                                                                                                            |
| An offer that stays open for long                               | **Supported.** `executeBefore` is required but has no upper limit. The registry can withdraw a mint offer                                                                                                                                                                                   |
| A claim: whoever qualifies gets an item                         | **Recipe.** Your own template, signed by the registry, with a choice that the claimer controls and that exercises `NftRules_OfferMint`. The claimer still accepts                                                                                                                           |
| Items that arrive without a click                               | **Recipe.** The receiver signs a contract of yours that lets the registry act for it, with a choice that exercises `TransferInstruction_Accept`. Check there that the instruction and its item are your registry's: an accept runs the instruction's own code with the receiver's authority |
| Collection name, artwork or size                                | **Recipe.** Your own contract or web document. CIP-0133 leaves collection metadata out of scope                                                                                                                                                                                             |
| Royalties                                                       | **Not enforceable.** A venue can add a royalty payment to a settlement, but an owner can also transfer an item without payment                                                                                                                                                              |
| Content that can never change                                   | **Fork.** The reference lets the registry replace the content of an unlocked item, as the CIP permits. The CIP defines no key that would tell a wallet that content is final                                                                                                                |
| Burns allowed in one collection and refused in another          | **Fork**, or a second registry party. `burnsAccepted` applies to the whole registry                                                                                                                                                                                                         |
| A lock held by another party, for rental or collateral          | **Fork.** The registry holds every lock. For some cases a committed allocation without a deadline is enough: only its executors can end it                                                                                                                                                  |
| Sale of a new soulbound item against payment in one transaction | **Fork.** The reference allocates only transferable items that already exist                                                                                                                                                                                                                |
| Venues that know only CIP-0056 (V1) allocations                 | **Fork.** The reference supports V1 holdings and transfers, but only V2 allocations                                                                                                                                                                                                         |

A recipe is code that you write and review. This repository has no example of one.

## Fork the reference

1. **Rename the package.** Change `name` in `daml.yaml`. Canton treats packages with the same name
   as versions of one package, so a fork called `NftProfileReference-v01` would clash with the
   original. Rename the module too, so that nobody confuses the two template ids. Then put the new
   DAR name in `data-dependencies` in `Test/daml.yaml` and `examples/quickstart/daml.yaml`, and the
   new module name in the imports under `Test/` and `examples/`. If you rename the directory, change
   `multi-package.yaml` too.
2. **Rename the keys** that start with `nft-profile-reference/` (`rulesContextKey`,
   `settlementBatchContextKey`, `instructionModeKey`, `instructionRevocableKey`). They belong to the
   reference. `grep -rn 'nft-profile-reference/' Test reference-registry` finds the tests and the
   server code that spell them out.
3. **Keep the interface package and `NftProfileUtils` as DAR dependencies.** Do not copy the `Nft`
   interface into your package: it would get another package id, and wallets would not find your
   items.
4. **Change the behaviour, then the comments.** The module header lists what the ledger enforces.
   Each line is a promise to your users.
5. **Run the tests**, with `npm run build` and `npm test`. `referenceAdapter` in
   `Test/daml/NftConformance/TestReference.daml` is a complete adapter. With the new import it
   drives your package.
6. **Run the server.** Set `REGISTRY_PACKAGE_NAME` and `REGISTRY_MODULE_NAME`, and change
   `RULES_CONTEXT_KEY` in `reference-registry/src/daml.ts` to your new `rulesContextKey`. See
   [Serve your own templates](../reference-registry/README.md#serve-your-own-templates).

## Write your own templates

Start from [`ExampleAdapter.daml`](../Test/daml/NftConformance/ExampleAdapter.daml): a soulbound,
revocable membership card in two templates, with its conformance test. It is the least that a
registry needs, not a design to copy.

The tables below map each rule of the CIP to the interface that carries it, the helper that covers
it and the conformance check that tests it. Section numbers refer to
[CIP-0133](https://github.com/canton-foundation/cips/blob/main/cip-0133/cip-0133.md). Helpers
without a prefix are in [`NftProfileUtils`](../NftProfileUtils/daml/Nft/Profile/Utils.daml). Those
marked "Splice" are in the DAR `splice-token-standard-utils`.

### Every item

| Rule                                                                                                                                              | Interface                  | Helper                                                                                               | Conformance check                                                                                                    |
| ------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------- | ---------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| The amount is `1.0`, the owner is set, and the id and the metadata have the right form (3, 4, 7)                                                  | `Holding` (V2)             | `nftInstrumentId` builds the id. `nftHoldingProblems` in the `ensure` clause checks the rest         | `mint offer`                                                                                                         |
| The same template implements `Nft` (8)                                                                                                            | `Nft`                      | `nftViewProblems`: an item does not replace itself                                                   | `mint offer`, `public fetch`                                                                                         |
| An id is never issued twice, also after a burn or a revocation (3)                                                                                | None                       | None. See `NftCollection` in the reference for a record of issued ids                                | `enforced uniqueness`, and the same `after a transfer`, `after a burn` and `after a revocation`, for `enforced` only |
| The id names no holder and has no personal data (3)                                                                                               | None                       | `instrumentIdPrivacyProblems` finds a full party id only                                             | None                                                                                                                 |
| A mint should be an offer that the receiver accepts (6)                                                                                           | `TransferInstruction` (V2) | `mintAccount` (Splice) is the sender                                                                 | `mint offer`, `instruction actors`; `co-actors` is advice                                                            |
| Each created or archived holding is reported in exactly one event (5)                                                                             | `EventLog`                 | `logMint`, `logTransfer`, `logBurn`, `logMergeSplit` (Splice), `logNftRevoke`, `logNftContentChange` | Every check                                                                                                          |
| A content change keeps everything but `meta`, and never touches a locked item (7)                                                                 | None, your own choice      | `contentChangeProblems`                                                                              | `content change`, `content change of a locked item`                                                                  |
| A revocation should give a reason (6)                                                                                                             | None, your own choice      | `logNftRevoke`                                                                                       | `revocation`, `revocation reason`                                                                                    |
| An independent operator should sign (6)                                                                                                           | None                       | None. See `holdingCustodians` in the reference                                                       | `public fetch` for the signatories the adapter names                                                                 |
| An item declared not revocable should be signed by its owner. This is advice of this repository. The CIP says only that `revocable` states intent | None                       | None. See `holdingCustodians` in the reference                                                       | `custody`, which is advice                                                                                           |
| The registry serves every choice context, and `decimals` is `0` (4, 5)                                                                            | HTTP API                   | [`reference-registry`](../reference-registry/README.md)                                              | None: off-ledger                                                                                                     |

### Soulbound items

| Rule                                               | Interface                                             | Helper                                                    | Conformance check                                   |
| -------------------------------------------------- | ----------------------------------------------------- | --------------------------------------------------------- | --------------------------------------------------- |
| Every transfer except a mint or a burn fails (5)   | None if you have no factory, else `TransferFactory`   | Check `nft.mode` before anything else. See `transferImpl` | `soulbound transfer`                                |
| Every allocation except a mint or a burn fails (5) | None if you have no factory, else `AllocationFactory` | See `allocateImpl`                                        | `soulbound allocation`, `mint and burn allocations` |
| The owner may burn, if you allow it (4)            | `TransferFactory`, receiver `burnAccount` (Splice)    | `logBurn` (Splice)                                        | `burn`                                              |

A registry with no transfer factory and no allocations has the least to write. The card example is
one.

### Transferable items

Implement all of the first table, and also:

| Rule                                                           | Interface                                              | Helper                                                               | Conformance check                                                                                      |
| -------------------------------------------------------------- | ------------------------------------------------------ | -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| The owner can transfer the item through the token standard (5) | `TransferFactory`, `TransferInstruction`               | See `transferImpl`, `acceptImpl` and `returnToSender`                | `transfer`, `transfer actors`, `transfer deadlines`; `single-step transfer` and `co-actors` are advice |
| One input holding, amount `1.0`, no split and no merge (4)     | `TransferFactory`                                      | None                                                                 | `whole items`, `no split or merge`, `mint through the transfer factory`; `self-transfer` is advice     |
| A transfer keeps the id, `meta` and the `Nft` view (3, 5, 7)   | None                                                   | `transferPreservesProblems`. Create the new holding from the old one | `transfer`                                                                                             |
| V1 wallets should be able to hold and move the item (5)        | V1 `Holding`, `TransferFactory`, `TransferInstruction` | The `...DefaultImplUsingV2` functions (Splice)                       | `V1 mint offer`                                                                                        |

**V1 and V2 choices archive differently.** The V1 choices on a transfer instruction are consuming:
the ledger archives the instruction. The V2 choices are not: your code must archive it, or the
receiver can accept twice. The reference passes the caller to `archiveIfCalledFromV2`.

### Settlement against payment

Optional. Only for transferable items, and the largest part of the reference:

| Rule                                                                                                                           | Interface                         | Helper                                                           | Conformance check                                                                     |
| ------------------------------------------------------------------------------------------------------------------------------ | --------------------------------- | ---------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| The receiver gets the same id, `meta` and `Nft` view, though it settles its own allocation (5)                                 | `AllocationFactory`, `Allocation` | See `NftAllocatedItem`                                           | `allocation swap`                                                                     |
| An allocation sends one whole item, and only its authorizer allocates (4)                                                      | `AllocationFactory`               | See `allocateImpl`                                               | `whole-item allocations`, `allocation actors`                                         |
| Only the executors settle, before the deadline, and only with both sides of each leg                                           | `SettlementFactory`, `Allocation` | `fetchAndValidateAllocations` (Splice)                           | `allocation actors`, `joint executors`, `allocation deadline`, `one-sided settlement` |
| Its authorizer should be able to withdraw an allocation and its executors to cancel it. Then the item is free again, unchanged | `Allocation`                      | `allocationV2_cancelDefaultImpl` (Splice), `releaseAllocation`   | `allocation release`, `withdraw and cancel`, `committed allocation`                   |
| No settlement copies or destroys an item (4)                                                                                   | `SettlementFactory`               | `fetchAndValidateAllocations` (Splice). See `NftSettlementBatch` | `one-sided settlement`, `iterated settlement`, `mint and burn allocations`            |

An item has no spare balance, so settling the two sides of a leg apart copies it or loses it. The
reference settles both sides in one batch or not at all.

## Run the conformance suite

The suite is a Daml Script library. You write an `Adapter`, a record that tells the suite how to
drive your templates, and a one-line test.

Build this repository first, as the [README](../README.md#quickstart) says. Then set up a test
package next to it. Copy the DARs, because the next build of this repository deletes its build
directory. Run these commands in the directory that holds your clone:

```bash
mkdir -p my-nft-test/dars my-nft-test/daml/NftConformance
cp canton-nft-profile/generated/build/*/.daml/dist/*.dar my-nft-test/dars/
cp canton-nft-profile/libs/splice/daml/dars/*.dar my-nft-test/dars/
cp canton-nft-profile/Test/daml/NftConformance/ExampleAdapter.daml my-nft-test/daml/NftConformance/
```

`my-nft-test/daml.yaml`:

```yaml
sdk-version: 3.4.10
name: my-nft-test
version: 0.0.1
source: daml
dependencies:
  - daml-prim
  - daml-stdlib
  - daml-script
data-dependencies:
  # The profile.
  - dars/fairmint-placeholder-splice-api-token-non-fungible-v1-0.0.1.dar
  - dars/NftProfileUtils-v01-0.1.0.dar
  - dars/NftProfileConformance-v01-0.1.0.dar
  # The Splice token standard.
  - dars/splice-api-token-metadata-v1-1.0.0.dar
  - dars/splice-api-token-holding-v1-1.0.0.dar
  - dars/splice-api-token-holding-v2-1.0.0.dar
  - dars/splice-api-token-transfer-instruction-v1-1.0.0.dar
  - dars/splice-api-token-transfer-instruction-v2-1.0.0.dar
  - dars/splice-api-token-transfer-events-v2-1.0.0.dar
  - dars/splice-api-token-allocation-v2-1.0.0.dar
  - dars/splice-api-token-allocation-instruction-v2-1.0.0.dar
  - dars/splice-token-standard-utils-2.0.0.dar
build-options:
  # The example's templates are in this test package.
  - -Wno-template-interface-depends-on-daml-script
```

Run it:

```bash
cd my-nft-test
PATH="$HOME/.dpm/bin:$PATH" dpm test
```

`test_example_conformance` runs the suite against the card templates of the example, and passes. Now
add your own package's DAR to `data-dependencies`, and replace the example's templates and adapter
by yours.

Three conditions:

- **The same SDK.** The test package must use exactly the `sdk-version` that the suite was built
  with. Another version fails with a type error about `Script`. To use another version, build the
  suite from source with it. Your templates can use any SDK whose DARs this SDK can read.
- **A static clock.** The suite moves the time past deadlines. `dpm test` has a static clock.
- **A new ledger for each run.** The suite uses fixed token ids. `dpm test` starts a new ledger for
  each test.

### Write the adapter

`minimalAdapter` takes the six things that every registry has: a label, the registry party, the
`Nft` view of its items, how to offer a mint, how to disclose a holding, and how to recognise a
holding in a transaction. Everything else is off. Switch on what you have:

```haskell
cardAdapter : Party -> Adapter
cardAdapter registry = minimal with
    revoke = Some \holdingCid reason -> pure Submission with
      submitters = [registry]
      disclosures = []
      commands = exerciseCmd (fromInterfaceContractId @Card holdingCid) Card_Revoke with reason
  where
    minimal = minimalAdapter "cards" registry cardView offerCard discloseCard decodeCard
```

The other fields are `transferFactory`, `burnsAccepted`, `updateContent`, `allocationFactory`,
`settlementFactory`, `allocationArgs`, `instructionArgs`, `v1MintOffers`, `trustedSignatories`,
`transferDuration` and `strict`. Each has a comment in
[`Conformance.daml`](../NftProfileConformance/daml/Nft/Profile/Conformance.daml). Two rules:

- The suite also asks for things that you must refuse, such as half an item. The adapter must build
  that request too. The refusal has to come from your templates.
- `createdHolding` must recognise every template that is a holding of yours. The suite uses it to
  check the events.

Run the suite once for each configuration that you offer: each mode, each uniqueness, and each value
of `revocable`. `referenceAdapter` in
[`TestReference.daml`](../Test/daml/NftConformance/TestReference.daml) is an adapter with every part
on.

### Read the report

Each check passes, fails, warns or is skipped:

- **Failed:** the item breaks a rule that the CIP or CIP-0112 states as a MUST, or one of the few
  SHOULD and SHOULD NOT rules that the module header lists.
- **Warning:** it does not follow a recommendation, or advice that the CIPs do not give.
  `strict = True` turns warnings into failures. What the implementation does in such a check must
  still be sound: a copied, lost or altered item, or wrong events, is a failure.
- **Skipped:** the adapter says that you do not have this part. Read these lines. A check that is
  skipped by mistake proves nothing.

`dpm test` prints nothing for a test that passes. To see the lines, run the script itself. For the
cards, 6 checks pass and 30 are skipped:

```bash
PATH="$HOME/.dpm/bin:$PATH" dpm build
PATH="$HOME/.dpm/bin:$PATH" dpm script --dar .daml/dist/my-nft-test-0.0.1.dar \
  --script-name NftConformance.ExampleAdapter:test_example_conformance --ide-ledger --static-time
```

```text
PASSED mint offer (CIP-0133 sections 3, 4, 6 and 7)
SKIPPED V1 mint offer (CIP-0056): the adapter declares v1MintOffers = False
PASSED instruction actors (CIP-0112 section 4.3.2)
PASSED co-actors (advice, from CIP-0112 section 4.3.2)
PASSED public fetch (CIP-0133 sections 3, 8 and 9)
SKIPPED custody (advice, from CIP-0133 section 6): it applies only to items declared revocable = Some False
SKIPPED soulbound transfer (CIP-0133 section 5): the adapter names no transferFactory
```

To keep a check from being skipped unnoticed, compare the list in a test, as `test_example_report`
does.

## Before you publish

- The suite runs your choices. It cannot show that nothing else in your code creates a holding.
  Review that yourself, and have an independent operator sign each holding.
- The suite does not test the registry server, accounts with a provider, or V1 transfers and
  allocations. The module header has the full list.
- Publish the registry's and the operators' party ids and your template ids, with their package ids.
  Verifiers need them (section 6).
- Say what rests on trust, as [TRUST-BOUNDARY.md](../TRUST-BOUNDARY.md) does for the reference.
