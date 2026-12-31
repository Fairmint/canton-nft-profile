# NFT profile reference registry server

A small off-ledger registry server for the `NftProfileReference-v01` Daml package, the reference
implementation of the Canton NFT Profile (CIP-0133). It answers the Splice token-standard HTTP API
(CIP-0056 and CIP-0112) for one registry admin party. Any token-standard wallet can use it to read
the registry's items and to accept, reject and withdraw its mint offers and transfers. Apps can use
it to allocate and settle the items.

It is a reference to read and copy, not a product: TypeScript run directly by Node 24 (type
stripping), no runtime dependencies, and no cache or store of its own. It is not published as
an npm package.

- [Run it](#run-it)
- [Configuration](#configuration)
- [Routes](#routes)
- [Health checks](#health-checks)
- [Limits](#limits)
- [Serve your own templates](#serve-your-own-templates)
- [Embed it](#embed-it)
- [Restrict lookups](#restrict-lookups)
- [Tests](#tests)
- [Milestone 1 evidence and the reviewer pack](#milestone-1-evidence-and-the-reviewer-pack)

## Run it

You need:

- Node 24 or later.
- The Ledger JSON API v2 of a participant that hosts the registry admin party and has the
  `NftProfileReference-v01` DAR.
- A token whose user has `readAs` (or `actAs`) for the admin party. The server reads as that party,
  which signs every contract of its registry, and submits nothing.
- An active `NftRules` contract of the admin. The server cannot answer factories and choice contexts
  without one.

```bash
cd reference-registry
LEDGER_API_URL=http://localhost:3975 \
  REGISTRY_ADMIN_PARTY='<admin party>' \
  LEDGER_API_TOKEN='<token>' \
  LISTED_COLLECTIONS='*' \
  npm start
curl http://127.0.0.1:8080/readyz
curl http://127.0.0.1:8080/registry/metadata/v1/instruments
```

At startup the server logs which collections it lists and withholds. It logs a warning, and keeps
running, when it cannot read the registry's rules from the ledger.

Give wallets the server's base URL as the registry URL: every path of the token standard starts with
its own `/registry` prefix. Put the server behind a reverse proxy that terminates TLS and limits
requests (see [Limits](#limits)).

## Configuration

The server reads only these environment variables. It exits with an error when a required one is
missing or one is malformed.

| Variable                | Default                   | Meaning                                                                                                                         |
| ----------------------- | ------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `LEDGER_API_URL`        | required                  | Base URL of the participant's Ledger JSON API v2, with its scheme, e.g. `http://localhost:3975`                                 |
| `REGISTRY_ADMIN_PARTY`  | required                  | The registry party: `NftRules.admin` and `instrumentId.admin` of its items                                                      |
| `LEDGER_API_TOKEN`      | none                      | Bearer token for the Ledger API                                                                                                 |
| `LEDGER_API_TOKEN_FILE` | none                      | A file holding the token, read on every request so another process can refresh it; not together with `LEDGER_API_TOKEN`         |
| `LISTED_COLLECTIONS`    | none                      | [Collection ids](#collection-ids) whose items `listInstruments` returns, or `*` (see [Private by default](#private-by-default)) |
| `WITHHELD_COLLECTIONS`  | none                      | [Collection ids](#collection-ids) whose items the server answers nothing for; it wins over `LISTED_COLLECTIONS`                 |
| `REGISTRY_OPERATORS`    | none                      | Comma-separated operators of the rules contract to use when a request does not decide it and the admin has several              |
| `REGISTRY_PACKAGE_NAME` | `NftProfileReference-v01` | Daml package name of the templates, for a renamed copy (see [Serve your own templates](#serve-your-own-templates))              |
| `REGISTRY_MODULE_NAME`  | `Nft.Profile.Reference`   | Daml module of the templates, for a renamed copy                                                                                |
| `CORS_ORIGIN`           | none                      | `Access-Control-Allow-Origin` for browser wallets                                                                               |
| `HOST`                  | `127.0.0.1`               | Listen address                                                                                                                  |
| `PORT`                  | `8080`                    | Listen port                                                                                                                     |

### Collection ids

`LISTED_COLLECTIONS` and `WITHHELD_COLLECTIONS` are comma-separated, and spaces around an id are
dropped. A collection id may itself contain a comma, or start or end with a space or `[`. Write such
ids as a JSON list, which the server expects when the value starts with `[`:

```bash
WITHHELD_COLLECTIONS='["Acme, Inc", "drafts"]'
```

At startup the server prints each id it read in quotes. It warns when the registry's rules declare
no collection with a configured id, as after a typing error. A withheld collection with a misspelled
id is not withheld.

## Routes

Paths and body shapes come from the Splice OpenAPI documents (`token-standard/splice-api-token-*` at
the `spliceRef` pinned in [`../splice-dars.json`](../splice-dars.json)).

| API                         | Method and path                                                                                           |
| --------------------------- | --------------------------------------------------------------------------------------------------------- |
| `token-metadata-v1`         | `GET /registry/metadata/v1/info`                                                                          |
|                             | `GET /registry/metadata/v1/instruments?pageSize&pageToken`                                                |
|                             | `GET /registry/metadata/v1/instruments/{instrumentId}`                                                    |
| `transfer-instruction-v1`   | `POST /registry/transfer-instruction/v1/transfer-factory`                                                 |
|                             | `POST /registry/transfer-instruction/v1/{transferInstructionId}/choice-contexts/{accept,reject,withdraw}` |
| `transfer-instruction-v2`   | `POST /registry/transfer-instruction/v2/transfer-factory`                                                 |
|                             | `POST /registry/transfer-instruction/v2/{transferInstructionId}/choice-contexts/{accept,reject,withdraw}` |
| `allocation-instruction-v2` | `POST /registry/allocation-instruction/v2/allocation-factory`                                             |
| `allocation-v2`             | `POST /registry/allocation/v2/settlement-factory`                                                         |
|                             | `POST /registry/allocations/v2/{allocationId}/choice-contexts/{withdraw,cancel}`                          |

Not served, because the reference package has nothing behind them: the allocation-instruction choice
contexts (an allocation is created at once, never as an instruction), and every V1 allocation path
(the package has no V1 allocations).

Errors are `{ "error": "<message>" }` with one of these statuses:

| Status | Meaning                                                                                                            |
| ------ | ------------------------------------------------------------------------------------------------------------------ |
| `400`  | The request is malformed or too large, or the ledger would refuse it                                               |
| `404`  | Unknown contract, instrument or path, or the registry has no rules contract                                        |
| `405`  | Wrong method; the `Allow` header names the right one                                                               |
| `409`  | Several rules contracts match; the operator sets `REGISTRY_OPERATORS`                                              |
| `413`  | The request body is over 1 MiB                                                                                     |
| `500`  | The ledger cannot be read. This never means that a contract does not exist. The detail goes to the server log only |

### Instruments

Every item is one instrument with `decimals = 0`. The server finds items in the admin's active
`NftHolding` contracts and in pending mint offers (`NftTransferInstruction` with a `mintItem`), so a
wallet can show an offer before it is accepted.

| Field                                                | Value                                                                                                                                                                                            |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `name`                                               | The item's `cip-133/nft-name`, or its token id                                                                                                                                                   |
| `symbol`                                             | Its collection id                                                                                                                                                                                |
| `totalSupply`                                        | `1` for an issued item, `0` for an offered one                                                                                                                                                   |
| `supportedApis`                                      | Every API above for a transferable item. Only the metadata, holding and transfer-instruction APIs for a soulbound item, whose mints and burns use transfer instructions (profile CIP, section 5) |
| `accountInputFieldsToShow`, `showAccountInputFields` | For a transferable item, `["provider", "accountId"]` and `true`: a receiver may be an account with a provider or an id, such as one at a custodian (CIP-0112, section 5.2)                       |

The profile CIP also recommends that `supportedApis` names `splice-api-token-non-fungible-v1` for
every item. The server leaves it out, because Splice has not published that package and the items
implement a placeholder for it.

`listInstruments` returns 25 items a page by default and at most 200. A larger `pageSize` is cut to
200, and `nextPageToken` says there is more.

### Private by default

The profile CIP (section 9) makes items private by default, and so does the server:

- `listInstruments` returns only the items of the collections in `LISTED_COLLECTIONS`. Every other
  item is unlisted.
- `LISTED_COLLECTIONS=*` lists every collection that is not withheld, including those declared later
  with `NftRules_DeclareCollection`. `*` is reserved here: it is also a legal collection id, and a
  collection with that id cannot be listed alone.
- `getInstrument` answers for any existing item, listed or not, so a wallet that holds an item can
  read `decimals` and `supportedApis`. An unlisted item's id is known only to the parties the item
  is shared with, and protects the entry as a contract id protects the other endpoints. So its token
  id should be unguessable, such as a random UUID, not a serial number.
- An unknown id, a malformed id, another admin's id, a burned or revoked item and an item of a
  collection named in `WITHHELD_COLLECTIONS` all get the same
  `404 {"error":"instrument not found"}`, so the answer never confirms a guessed id of a withheld
  collection. The server looks up a withheld item like any other before it answers, so the time and
  a ledger failure do not tell it from an unknown id either.
- The routes that name a contract answer for an item of a withheld collection as for a contract that
  does not exist: the transfer-instruction and allocation choice contexts with 404, and the
  transfer, allocation and settlement factories with the 400 they give for an input that is not an
  active item or allocation of this registry. An allocation is withheld when any of its legs is an
  item of a withheld collection.
- The allocation factory answers only a request whose legs all name items that a lookup by id would
  find (existing, of this registry, not withheld), so the admin party alone, which
  `/registry/metadata/v1/info` publishes, does not get the rules contract. A receipt allocation
  names no input holding, so its legs are what it must prove.

**The rules contract lists every collection id.** `NftRules.collections` maps every collection the
registry issues in to its uniqueness: it is the on-ledger record that each collection is declared
once, with one uniqueness, before its first item (`NftRules_DeclareCollection`). Every response that
discloses the rules (each factory and each choice context) therefore hands its caller every declared
collection id, withheld and unlisted collections included: in the `createdEventBlob` always, and in
`debugPayload` unless the request sets `excludeDebugFields`. Listing and withholding hide items, not
collection ids. A registry whose collection ids are themselves confidential (one collection per
issuer, say) must not rely on this server to keep them: it runs a separate registry admin, and so a
separate rules contract, per audience that may see them.

### Choice contexts and disclosed contracts

The server builds exactly what the Daml code reads (see the module header and `eventLogFromContext`
in `NftProfileReference/daml/Nft/Profile/Reference.daml`;
`Test/daml/NftConformance/TestReference.daml` builds the same answers in Daml Script). Every
contract named in a context is also untrusted input on the ledger: the package fetches it as its own
template and checks it belongs to the registry.

| Request                                                | `choiceContextData.values`                                                                                                                          | `disclosedContracts`                                                                                      |
| ------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| transfer factory (V1, V2)                              | none, or `nft-profile-reference/preapproval` when the receiver has pre-approved the transfer; the rules contract is the factory and the event log   | the rules, and the pre-approval that the context names                                                    |
| transfer instruction accept, reject, withdraw (V1, V2) | `nft-profile-reference/rules`: the rules                                                                                                            | the rules, and the locked holding of a pending transfer while it is active (a mint offer locks none)      |
| allocation factory                                     | none                                                                                                                                                | the rules                                                                                                 |
| settlement factory                                     | none: `SettlementFactory_SettleBatch` builds the context, `nft-profile-reference/rules` and `nft-profile-reference/settlement-batch`, on the ledger | the rules, and the locked holdings and allocated items of each allocation, which the executors do not see |
| allocation withdraw, cancel                            | `nft-profile-reference/rules`                                                                                                                       | the rules, the locked holdings and the allocated items                                                    |

The server never serves `nft-profile-reference/settlement-batch`: the batch proof exists only inside
`SettlementFactory_SettleBatch`, and an `Allocation_Settle` exercised directly is refused.

**Which rules contract.** A registry normally has one. After a change of operators, its older items,
transfers and allocations still have the old operators, and what the package accepts depends on the
choice:

- **Transfer factory, allocation factory with an input holding, settlement factory:** the package
  requires the rules to have exactly the operators of the holding or the allocations. The server
  uses the rules contract that does. If there is none, it answers `400`: the registry must first
  move the item to its current operators, or the allocations must be withdrawn or cancelled and made
  again.
- **The choice contexts, and the allocation factory without an input holding (a receipt):** the
  package accepts any rules contract of the registry. So a transfer or mint offer opened before the
  change can still be accepted, rejected or withdrawn, and an allocation withdrawn or cancelled. The
  server uses the rules contract with the operators of the instruction or allocation, else the one
  with `REGISTRY_OPERATORS`, else the only one of the admin. If several remain, it answers `409`.

**A context goes stale when the rules contract is replaced.** Declaring a collection
(`NftRules_DeclareCollection`), like any other choice that recreates the rules, archives the rules
contract and creates a new one. A factory id or choice context fetched before that names the
archived contract, and a submission with it fails because the contract is not found or not active.
The server always answers with the current one:

- **Wallets and apps:** fetch the factory or context just before submitting. When a submission fails
  because a contract is missing or not active, fetch a fresh factory or context and retry once with
  it. If the server then answers 404 for the instruction or allocation itself, that was decided
  already: do not retry.
- **Registry operators:** declare collections ahead of time, not while holders are signing.

### Transfer kinds and refusals

The transfer factory reports `transferKind` as the package behaves: `direct` for a burn (when the
registry accepts burns), for a V2 transfer whose actors include every party of the receiving
account, and for a transfer that the receiver has pre-approved. It is `self` when nobody else has to
approve a transfer because both accounts have the same owner. Otherwise it is `offer`. A burn is a
transfer to the token standard's burn account (no owner, no provider, id `cip-112/burn`).

A V1 transfer names only the owners. The ledger reads the rest of an account that is not basic from
the transfer's metadata (`cip-112/receiver.provider` and `cip-112/receiver.id`, the same for
`sender`), and so does the server. Its only actor is the sender, so a V1 transfer to another account
of the same owner, without another provider, is `self`.

**Pre-approvals.** For any other transfer, V1 or V2, the server reads the active `NftPreapproval`
contracts that name the registry. It uses one for exactly the receiving account that covers
transfers, the item's collection and its operators, and that is valid for at least another minute.
If several fit, it uses the one that is valid longest. It names it in the context and discloses it.
If none fits, or if they cannot all be read in time (see [Limits](#limits)), the answer is an
`offer`. When a transfer fails because the pre-approval was cancelled or expired in the meantime,
fetch a fresh factory and try again.

A pre-approved transfer also needs the participant of the receiving account's owner and provider to
confirm it, which an offer does not. While that participant is down, the transfer fails, and a fresh
factory names the same pre-approval again. The sender can then send an offer: leave
`nft-profile-reference/preapproval` out of the context and submit with the same factory. The
receiver accepts the offer later, or the registry completes it with the pre-approval.

A mint has no route here: the registry submits it, and names the pre-approval itself.

A factory refuses with 400 what the ledger would refuse, where the request and the item show it. The
ledger still decides everything else, such as the requested times and the actors.

- The transfer factory refuses an instrument of another admin, an input that is not one active item
  of this registry, an input that is not the named instrument or not in the sender's account, a
  locked item, a burn when the rules do not accept burns, a receiver with no owner that is not the
  burn account, a soulbound item (other than a burn) and a self-transfer. An item is locked when its
  lock has no `expiresAt` or one more than a minute ahead; a lock closer to its expiry is left to
  the ledger, whose clock may differ. It also refuses a V1 transfer from an account with another
  provider, because a V1 transfer acts as the sender alone; such an account needs V2.
- The allocation factory refuses an instrument of another admin, legs that name no item of this
  registry, more inputs than items sent, an input that is not an active item of this registry or
  that no leg names, a soulbound item, and items of different rules contracts.
- The transfer, allocation and settlement factories refuse items and allocations whose operators are
  not those of the registry's rules (see above).
- The settlement factory refuses an allocation that is not an active one of this registry or that is
  named twice, and allocations with different operators.

In a request, an absent optional field means the same as `null`: a burn's receiver may be
`{ "id": "cip-112/burn" }`. Debug fields (`debugPackageName`, `debugPayload`, `debugCreatedAt`) are
included unless the request sets `excludeDebugFields`.

## Health checks

| Route          | Answer                                                                                                                                                               |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /healthz` | `200 {"status":"ok"}` while the process runs. It does not read the ledger: use it for liveness                                                                       |
| `GET /readyz`  | `200 {"status":"ready"}` when the server can read the ledger end and at least one `NftRules` contract of the admin, else `503` with an `error`: use it for readiness |

`/readyz` fails on a wrong ledger URL, a missing or expired token, a missing DAR and a wrong admin
party. For a new registry it also fails until its rules contract exists.

On `SIGTERM` or `SIGINT` the server takes no new connections, finishes the requests in progress and
exits. After 10 seconds it closes the connections that are still open. A second signal makes it exit
at once. `npm start` replaces its shell with the server, so a signal to `npm` reaches it. Under a
supervisor or in a container you can also run `node src/main.ts` directly.

## Limits

**Request size.** A request names at most 100 allocations (settlement factory) or 100 items
(allocation factory), and its body is at most 1 MiB. The server refuses a larger one before it reads
the ledger. The allocations of a settlement may send at most 100 items together. The server reads at
most 10 of a request's contracts at a time and stops soon after the first allocation that is not
this registry's.

**Ledger reads.** The server uses `GET /v2/state/ledger-end`, `POST /v2/state/active-contracts-page`
(template filters by package name, 200 contracts a page) and
`POST /v2/events/events-by-contract-id`. It reads the ledger afresh for each answer, all pages and
templates of an item scan at one ledger offset.

**Participants without paging.** Canton 3.5 and older have no `POST` page endpoint. There the server
falls back to `POST /v2/state/active-contracts`, which answers `413` instead of truncating when a
result exceeds the participant's `http-list-max-elements-limit`. **The default limit is 200.** Once
the registry has more than 200 `NftHolding` contracts or more than 200 `NftTransferInstruction`
contracts, `listInstruments`, every lookup by id and the allocation factory answer `500`. The other
routes keep working. Raise the limit in the participant's configuration:

```hocon
canton.participants.<participant>.http-ledger-api.websocket-config.http-list-max-elements-limit = 10000
```

**Cost of a lookup.** `getInstrument`, `listInstruments` and the allocation factory each read every
item of the registry. One such scan runs at a time, and the requests that arrive meanwhile share the
next one, so load on the ledger does not grow with the number of requests. But any caller can start
one with any well-formed id. Limit the request rate per client at the reverse proxy when the server
is public.

**Cost of a transfer.** The transfer factory reads every `NftPreapproval` that names the registry,
unless the transfer is a burn or the receiver acts. Any party on the network can create one, so
their number is not in your hands. The server stops this read after 5 seconds. When it cannot read
them all, it logs that and answers with an `offer`, which the receiver can accept as usual. This
also happens when they exceed the limit of a participant without paging (then raise the limit, as
above), or when the participant knows only a version of the package before 0.1.0. The Ledger API
cannot filter contracts by receiver. So if direct delivery must work whatever others create, keep
your own index of pre-approvals by receiving account, and pass a `LedgerReader` that reads them from
it.

**Your own index.** A registry with thousands of items passes its own index as
`RegistryOptions.instruments`, an `InstrumentSource` with two methods:

- `get(id)` returns one entry, or `undefined`. The registry also calls it for items of withheld
  collections and discards the answer. Answer those as fast as any other.
- `list({ afterId, limit, collections, withheld })` returns one page in id order.

The registry then reads no items from the ledger for metadata. It still applies the listing and
withholding policy. Fill the index from the active contracts at one offset and then from
`/v2/updates`, with `instrumentOf` (`src/registry.ts`) to make each entry. The factories and choice
contexts read the contracts they name from the ledger either way.

**One synchronizer.** The server assumes that all the registry's contracts stay on one synchronizer.
For a contract read by id, the Ledger API reports the synchronizer that sequenced its creation, and
the server puts that in the disclosed contract's `synchronizerId`. After a reassignment to another
synchronizer it is wrong: the token standard asks for the current one. The server also does not
answer the standard's `409` while a contract is being reassigned; it leaves the contract out. A
registry on several synchronizers needs an index that follows reassignments.

## Serve your own templates

**A renamed copy of the reference package:** set `REGISTRY_PACKAGE_NAME` (the `name` in its
`daml.yaml`) and `REGISTRY_MODULE_NAME` (the module with the templates). The template names and
their fields must be those of the reference. Fields the server does not know are ignored. A copy
that keeps the context key `nft-profile-reference/rules` needs no code change. If you renamed
`rulesContextKey` in the Daml module, as a fork should, set `RULES_CONTEXT_KEY` in `src/daml.ts` to
the same text. Otherwise your contracts do not find the rules in the contexts the server returns. Do
the same for `preapprovalContextKey` and `PREAPPROVAL_CONTEXT_KEY`.

**Other templates** need changes in these places:

| File              | Change                                                                                                                                               |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/daml.ts`     | The template names and the payload types the server decodes, and `RULES_CONTEXT_KEY`, the context key your choices read                              |
| `src/registry.ts` | `scanInstruments` and `instrumentOf` for metadata, `rulesContext` for choice contexts, and the refusals in `transferFactory` and `allocationFactory` |
| `src/server.ts`   | Only if your package has something behind a route that is not served, such as allocation instructions                                                |

The API leaves out `None` fields at the end of a record, so decode every `Optional` as possibly
`undefined`. The instrument id prefix `cip-133/id:nft/` is `PROFILE_NAMESPACE` in `src/daml.ts`, the
same constant as `profileNamespace` in `NftProfileUtils`; change both together.

## Embed it

The server is not a package to install: Node does not strip types inside `node_modules`. Copy the
`src/` directory (without `src/evidence/`, which the server does not need) into your repository and
mount `handle` in your own HTTP server:

```ts
import { createServer } from 'node:http';
import { json } from 'node:stream/consumers';
import { JsonApiLedger } from './registry/ledger.ts';
import { Registry } from './registry/registry.ts';
import { handle } from './registry/server.ts';

const adminParty = '<admin party>';
const ledger = new JsonApiLedger({
  url: 'http://localhost:3975',
  adminParty,
  token: async () => currentToken(),
});
const registry = new Registry({ ledger, adminParty, listedCollections: ['posters'] });

createServer(async (req, res) => {
  const body = req.method === 'POST' ? await json(req).catch(() => undefined) : undefined;
  const reply = await handle(registry, { method: req.method ?? 'GET', url: req.url ?? '/', body });
  res.writeHead(reply.status, { ...reply.headers, 'content-type': 'application/json' });
  res.end(JSON.stringify(reply.body));
}).listen(8080);
```

`handle` never throws. Your server limits the body size, as `readBody` in `src/server.ts` does.

## Restrict lookups

The server authenticates no caller. A registry MAY answer a lookup only for callers it has
authorized to read that item (profile CIP, section 9), for example when token ids are serial numbers
that can be guessed. To do that, check the caller before `handle` in your own server, and answer a
refusal exactly as an unknown id, so that ids cannot be probed:

```ts
import { INSTRUMENT_NOT_FOUND } from './registry/registry.ts';
import { handle, requestedInstrumentId } from './registry/server.ts';

const instrumentId = requestedInstrumentId(request.url);
const reply =
  instrumentId !== undefined && !(await mayRead(caller, instrumentId))
    ? { status: 404, body: { error: INSTRUMENT_NOT_FOUND } }
    : await handle(registry, request);
```

`requestedInstrumentId` reads the path as `handle` does; a check of your own on the raw URL can be
bypassed with a differently written path. The other routes name items too. The allocation factory
confirms that the items in its legs exist, and the contexts and factories answer whoever knows the
contract ids, so apply your check to those routes as well.

## Tests

```bash
cd reference-registry
npm ci
npm run typecheck
npm test
```

`npm test` runs the unit tests against an in-memory ledger: the context keys and disclosed contracts
of every endpoint, private-by-default listing and the identical 404, rules selection, the transfer
kinds and refusals, the answers after a change of operators, the request limits, routing and health
checks. `test/ledger.test.ts` runs the ledger client against a simulated Ledger JSON API that
enforces the 200-element limit.

`npm run test:localnet` runs `test/localnet.integration.ts` against a running LocalNet
(`npm run localnet:start` at the repository root) after `npm run build` there. It uploads the
`NftProfileReference-v01` DAR, allocates fresh parties, creates a rules contract and starts this
server as the admin. Then wallets that hold only the registry URL and their own party's Ledger API
connection, each a ledger user that can act as its one party only, find their instructions through
the V2 `TransferInstruction` interface and decide them with exactly the context and disclosed
contracts the server returned: a holder accepts and rejects mint offers and the registry withdraws
one; a receiver accepts and rejects transfers of a held item, whose locked holding it sees only
through the disclosure, and the sender withdraws one. A receiver also pre-approves the registry and
gets a mint and a transfer without an accept. After it cancels, a transfer is an offer again, and
the ledger refuses a mint that names the pre-approval. With `FAIRMINT_TEST_HOLDER_LEDGER_API_URL`
set to LocalNet's app-user participant (`http://localhost:2975`) the holders are on a participant
that does not host the admin. It skips when a Ledger JSON API does not answer or the DAR is not
built. Authentication defaults to the shared-secret JWT that `npm run localnet` configures; see the
file's header for the environment variables.

## Milestone 1 evidence and the reviewer pack

`src/evidence/` holds a script that shows the reference package's three Milestone 1 behaviours on
any ledger, with the holders' steps taken by a generic token-standard wallet, and a script that lets
a reviewer check the items it made.

The evidence run (`runEvidence` in `src/evidence/runner.ts`):

0. Finds the registry's rules, if any, and checks the two collection ids: each must be one
   `NftRules_DeclareCollection` accepts (non-empty, no `/`; `collectionIdProblems`), and they must
   differ. It asks the participant which versions of `NftProfileReference-v01` and of the V2
   transfer-instruction interface package (`splice-api-token-transfer-instruction-v2`) it would run
   for the four parties (`/v2/interactive-submission/preferred-packages`), on the rules'
   synchronizer when they exist, since every exercise of the run acts on them. It refuses a
   reference version older than `REFERENCE_PACKAGE_MIN_VERSION` (`src/daml.ts`; 0.1.0, the first
   version with pre-approvals), and an interface package other than exactly the build
   `TRANSFER_INSTRUCTION_V2_PACKAGE_ID` of `TRANSFER_INSTRUCTION_V2_VERSION`, the one the reference
   package data-depends on: an interface is identified by its package id and cannot be upgraded, so
   the wallets' `TransferInstruction_Accept` and `TransferFactory_Transfer` through another one
   would fail after the run had already written. `npm test` checks the version against the reference
   package's `daml.yaml`. The answer holds for one synchronizer, which it names. A caller can pin
   the run to a plan's answer (`EvidenceOptions.synchronizerId` and `packages`, every package the
   plan names): the run then refuses rules on another synchronizer, an answer for another
   synchronizer and a participant that would now run either package under another id, even at the
   same version. The run writes nothing before these checks pass, then pins every submission to both
   package ids (`packageIdSelectionPreference`) and to that synchronizer (`synchronizerId`), so the
   run executes exactly the packages its report names, on the synchronizer where they were found
   vetted.
1. Makes sure the registry's `NftRules` exists, with a transferable and a soulbound collection
   declared (`NftRules_DeclareCollection`). Rules and collections that exist are reused, so the run
   can repeat. The run creates the rules only if none exist, as the registry and the operator
   together. A reused rules contract's step names the package that created it (`reusedPackageId`),
   which may differ from the pinned one; the contract then runs as the pinned package.
2. Offers holder A one item of each collection (`NftRules_OfferMint`), each with a fresh random
   token id.
3. Holder A accepts both mint offers.
4. Holder A transfers the transferable item to holder B through the transfer factory, and holder B
   accepts.
5. Holder A tries to transfer the soulbound item to holder B. The registry's transfer factory
   refuses it, and the ledger refuses the same transfer when the wallet submits it with the rules
   contract the registry disclosed for the transferable item. Both refusals are recorded. The run
   fails if the ledger accepts the transfer or refuses it for another reason.

In steps 3 to 5 each holder is a wallet that knows only the registry URL and its own Ledger API
connection. It finds its instructions and holdings through the V2 `TransferInstruction` and
`Holding` interfaces, and exercises `TransferInstruction_Accept` and `TransferFactory_Transfer` with
exactly the choice context and disclosed contracts the registry returned, with one exception: if
holder B has pre-approved the registry, holder A leaves the pre-approval out in step 4, so that the
run still shows an offer and its acceptance. Its code names no reference template, but its
submissions are pinned like the rest of the run, to the reference and interface package ids and the
run's synchronizer, so the evidence does not show which packages a wallet's participant would pick
on its own.

`planEvidence` does step 0 and reads what step 1 would do, without writing: the packages and the
synchronizer a run would be pinned to (`packages`: the reference package, then the interface
package), the rules it would reuse (with the package that created them and their synchronizer) or
create, the collections it would declare, and every problem that would stop it before its first
write, such as an invalid or repeated collection id (format
`canton-nft-profile/m1-evidence-plan/v4`). A participant's refusal to name a version (HTTP 400) is a
problem; any other failure to ask, such as a 401, a 429 or a server error, is an error, not a plan.

The run writes a JSON report (format `canton-nft-profile/m1-evidence/v4`): the packages and the
synchronizer it was pinned to, each step's update id and contract ids, the created-event blobs of
the two minted items, both refusals, and a **reviewer pack** (format
`canton-nft-profile/reviewer-pack/v2`). The pack holds the blobs of the two items that are active at
the end (the transferable item held by holder B, the soulbound item held by holder A), each with the
signatories the ledger reported when the run saw it created, the registry party and the operator.

The reviewer-pack verifier (`verifyReviewerPack` in `src/evidence/verify.ts`) follows section 9 of
the profile CIP. A reviewer cannot see the private transactions, so for each item a verifier party
with no stake in it exercises `Nft_PublicFetch` with the item's blob as a disclosed contract. The
ledger returns the holding and `Nft` views and the signatories, and the item passes when
`publicFetchProblems` finds no problem: the expected registry and every required signatory signed
it, and it is a conforming item. `src/evidence/public-fetch.ts` is the Daml function
`publicFetchProblems` of `NftProfileUtils` in TypeScript, with the same problem texts; change both
together. Only an active contract can be disclosed, so an item that has moved on no longer verifies.
A careful reviewer sets the expected registry and signatories independently (`EXPECTED_ADMIN_PARTY`,
`REQUIRED_SIGNATORIES`) instead of taking them from the pack.

The verifier pins its submissions too. All the items of a pack must be on one synchronizer; a pack
whose items name none or span several is refused before anything is asked or submitted (verify each
synchronizer's items as a pack of their own). The verifier asks its own participant which versions
of the reference package and of the `Nft` interface package it would run on that synchronizer for
every party that takes part in an `Nft_PublicFetch`: the verifier, who submits it, and the holding's
signatories, who confirm it (the registry, all its operators and, for an item that is not revocable,
the account's parties; the owner of a revocable item, such as the run's soulbound one, is only an
observer). The pack claims each item's signatories, and the verifier asks for exactly those:
`EXPECTED_ADMIN_PARTY` and `REQUIRED_SIGNATORIES` are policy, who must have signed, not who will
confirm. A pack that understates the signatories can only get a refused submission, never a false
pass, because the verifier fails an item whose signatories the ledger reports otherwise. Every item
must name its owner, its signatories and the mode its label stands for (`transferable` or
`soulbound`); the verifier checks all three against the ledger. It refuses a reference package older
than `REFERENCE_PACKAGE_MIN_VERSION`, an interface package other than exactly the build
`NFT_INTERFACE_PACKAGE_ID` of `NFT_INTERFACE_VERSION` (`src/daml.ts`), and an answer for another
synchronizer. The interface package is exact because a Daml interface is identified by its package
id and cannot be upgraded: `NftProfileReference-v01` implements the `Nft` interface of the one
version its `daml.yaml` data-depends on, so if the participant preferred another interface version
or build, `Nft_PublicFetch` through it would fail. `npm test` checks the version against that file,
and the id against `released-packages.json`. Every `Nft_PublicFetch` is then pinned to both package
ids and to the synchronizer, and the report (format `canton-nft-profile/verification-report/v2` with
`--json`) names them. The pinned package computes every item's views. An item passes only if its
template is `Nft.Profile.Reference:NftHolding` of an accepted package: by default the pinned
reference package, so an item of another package, or of another template implementing the same
interfaces, fails. These claims (the template, the label's mode, the owner and the signatories
named) are checked for every item before the first submission (`itemClaimProblems`); if any item
fails them, nothing is submitted, and the other items fail as not verified, so a pack that cannot
pass costs the verifier no submission. Each item records what became of its `Nft_PublicFetch`
(`submission`): `committed`, `not submitted` (also when the verifier has no credentials for it),
`refused` (the participant answered with a 4xx other than 408, so nothing was committed) or
`unknown` (no answer, a timeout or a 5xx: the participant may still have committed it, so the item
fails without the report claiming the ledger refused it). `ACCEPTED_PACKAGE_IDS` replaces that list,
for example to accept items created by an earlier released version, whose views the pinned package
then computes.

Both need the `NftProfileReference-v01` DAR on the participant. The verifier's participant must be
connected to the items' synchronizer.

### Run them

```bash
cd reference-registry
export LEDGER_API_URL=http://localhost:3975 LEDGER_API_USER_ID='<user>' LEDGER_API_TOKEN='<token>'
export EVIDENCE_ADMIN_PARTY='<registry>' EVIDENCE_OPERATOR_PARTY='<operator>' \
  EVIDENCE_HOLDER_A_PARTY='<holder A>' EVIDENCE_HOLDER_B_PARTY='<holder B>'
npm run --silent evidence:plan
npm run --silent evidence -- --out evidence.json
VERIFIER_PARTY='<verifier>' npm run --silent evidence:verify -- evidence.json
```

`evidence:plan` reads the same variables as `evidence`. It writes nothing to the ledger, prints the
plan as JSON and exits with 1 when a run would stop before writing.

| Variable                                                            | Used by    | Meaning                                                                                                                             |
| ------------------------------------------------------------------- | ---------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `LEDGER_API_URL`                                                    | both       | Base URL of the participant's Ledger JSON API v2                                                                                    |
| `LEDGER_API_USER_ID`, `LEDGER_API_TOKEN`                            | both       | One ledger user, and its token, that acts as every party                                                                            |
| `LEDGER_API_CREDENTIALS`                                            | both       | Instead: JSON from party id to `{ "userId", "token" }`. The registry and the operator need the same entry to create the rules       |
| `EVIDENCE_ADMIN_PARTY`, `EVIDENCE_OPERATOR_PARTY`                   | `evidence` | The registry party, and an operator independent of it                                                                               |
| `EVIDENCE_HOLDER_A_PARTY`, `EVIDENCE_HOLDER_B_PARTY`                | `evidence` | The two holders                                                                                                                     |
| `REGISTRY_URL`                                                      | `evidence` | A running registry server. Without it, the registry's API is answered in the same process, reading the ledger as the registry party |
| `EVIDENCE_TRANSFERABLE_COLLECTION`, `EVIDENCE_SOULBOUND_COLLECTION` | `evidence` | Collection ids; default `m1-evidence-transferable` and `m1-evidence-soulbound`                                                      |
| `VERIFIER_PARTY`                                                    | `verify`   | The party that exercises `Nft_PublicFetch`                                                                                          |
| `EXPECTED_ADMIN_PARTY`, `REQUIRED_SIGNATORIES`                      | `verify`   | The registry, and comma-separated other signatories, each item must have; default the pack's                                        |
| `ACCEPTED_PACKAGE_IDS`                                              | `verify`   | Comma-separated package ids an item's template may come from; default: the reference package the verifier's participant runs        |

`verify` exits with 1 when an item fails. Both commands print progress to stderr.

The library entry point is `src/evidence/index.ts`. The runner and the verifier use only `fetch` and
`crypto.randomUUID`, and import only `src/daml.ts` of the registry, so another program can copy
them. `inProcessRegistry` (`src/evidence/in-process.ts`) also imports the registry server.

`npm test` runs `test/evidence.test.ts` against a simulated Ledger JSON API
(`test/simulated-ledger.ts`) and the real registry code. `npm run test:localnet` also runs the
evidence flow twice and the verifier on LocalNet, with every party on one participant under one
ledger user. With `FAIRMINT_TEST_EVIDENCE_OUT=<file>` it writes the report of its second run to that
file.
