# Digital Asset wallet SDK adapter

A holder wallet for the NFT Profile reference registry built on Digital Asset's
[`@canton-network/wallet-sdk`](https://www.npmjs.com/package/@canton-network/wallet-sdk) (pinned at
exactly `1.9.0`, with its `@canton-network/core-token-standard-service` at `2.9.0`). Nothing in it
is written for NFTs: it uses the SDK's Token Standard V2 calls, and it holds one party, that party's
own Ledger API connection and the registry URL. It is its own package so the reference server stays
dependency-free.

## What it calls

| Step                              | SDK call                                                                                                                  |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Find an offer or transfer         | `sdk.token.v2.transfer.pending(party)` (TransferInstruction V2 by interface)                                              |
| Find holdings                     | `sdk.token.v2.utxos.list({ partyId, includeLocked: true })` (Holding V2), locks by `TokenStandardService.isHoldingLocked` |
| Accept a mint offer or a transfer | `sdk.token.v2.transfer.accept(cid, [party], registryUrl)`: V2 `TransferInstruction_Accept`                                |
| Accept, CIP-0056 comparison       | `sdk.token.v1.transfer.accept({ transferInstructionCid, registryUrl })`: V1 `TransferInstruction_Accept`                  |
| Send an item (listed)             | `sdk.token.v2.transfer.create({ sender, recipient, amount: '1', instrumentId, registryUrl })`                             |
| Send an item (any), or burn it    | `TokenStandardService.getInstrumentAdmin(registryUrl)` then `.v2.transfer.createTransfer(args, registryUrl, prefetched?)` |
| Allocate items to a settlement    | `TokenStandardService.v2.allocation.createAllocation(args, registryUrl)`                                                  |
| Submit                            | `sdk.ledger.internal.submit({ commands, actAs: [party], disclosedContracts })`                                            |

The SDK's pending and holding queries are party-wide, so the adapter matches an instrument by the
registry's admin (read once from `/registry/metadata/v1/info`) and its id, never by id alone.

The SDK talks to the registry over HTTP with `registryAuth: 'none'`, so the wallet's ledger token
never reaches the registry, and passes on exactly the choice context and disclosed contracts the
registry returned.

Things to know about the SDK against this registry:

- `token.v2.transfer.create` finds the instrument by paging `listInstruments`. The reference
  registry is private by default and lists only `LISTED_COLLECTIONS`, so for an unlisted item it
  fails with `Asset with id ... not found`. The lower-level `createTransfer` takes the instrument
  admin directly (from `/registry/metadata/v1/info`) and works for any item.
- Every SDK transfer sets `splice.lfdecentralizedtrust.org/reason` in `transfer.meta` (empty without
  a memo). The reference accepts it.
- `token.v2.transfer.create` takes optional `actors`, `inputUtxos`, `meta` and `expirationDate`. The
  adapter leaves them out, because the defaults suit the reference: actors are the sender account's
  parties, the input is the one unlocked holding of amount 1, and the transfer expires after a day.
- The SDK rejects a registry error with the registry's parsed body (`{"error": ...}`) and does not
  expose the HTTP status.

## Run on LocalNet

Start LocalNet in shared-secret mode and build the DARs at the repository root
(`npm run localnet:start`, `npm run build`), then:

```bash
npm ci
npm run typecheck
DA_WALLET_SDK_REPORT_OUT=/tmp/da-wallet-sdk.json npm run test:localnet
```

The test (`test/localnet.integration.ts`) runs the registry admin on the app-provider participant
(`FAIRMINT_TEST_LEDGER_API_URL`, default `http://localhost:3975`), allocates two holders on the
app-user participant (`FAIRMINT_TEST_HOLDER_LEDGER_API_URL`, default `http://localhost:2975`) with a
ledger user each that can act as its one party only, starts two registry servers over HTTP on the
same admin (one private by default, one listing the test collections), and checks:

1. a holder accepts a mint offer through V2 (and, for comparison, another through V1);
2. a transferable item moves with a V2 transfer, created by the sender (both SDK paths) and accepted
   by the receiver;
3. a soulbound item's transfer is refused by the registry (HTTP 400, through both SDK paths) and by
   the ledger when the wallet deliberately bypasses the registry by passing a transferable item's
   factory and context as `createTransfer`'s `prefetched` argument;
4. the full life of a festival ticket, from [`src/life.ts`](src/life.ts): the holder accepts it with
   its collection, expiry and royalty details, the registry changes its content and marks it final,
   half of it cannot be transferred, it moves to the second holder, a party with no stake in it
   verifies it, and the second holder burns it. A soulbound badge beside it does not move. Of three
   revocable vouchers in one allocation without a deadline, the registry revokes two one by one and
   closes the allocation, which frees the third (needs `NftProfileReference-v01` 0.2.1).

By default it loads the DAR of the version `NftProfileReference/daml.yaml` names, from
`generated/build`. `FAIRMINT_TEST_DAR` points it at a built `NftProfileReference-v01` DAR elsewhere.
