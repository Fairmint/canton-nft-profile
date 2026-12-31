# Canton NFT Profile

Unique items on the [Canton Network](https://www.canton.network/): art, tickets, badges,
certificates, licences, game items. An item is an ordinary holding of the network's token standard
with amount 1, so wallets that support Token Standard V2 can hold, show and transfer it, and venues
can settle it against payment.

This repository implements CIP-0133, "Canton NFT Profile on Token Standard V2". The
[specification](docs/specification/README.md) is here too. The repository contains:

- the `Nft` interface that every item implements;
- a reference implementation in Daml, Canton's language for contracts, that you can use as it is;
- helpers and a conformance suite for your own implementation;
- a registry server that gives wallets what they need to accept and transfer items;
- a TypeScript reader that turns ledger data into items for a wallet, with no dependencies.

**This is a pre-1.0 reference for DevNet. It has not been audited.** Only the latest version is
maintained, and any version can change what an earlier one did. Read
[TRUST-BOUNDARY.md](TRUST-BOUNDARY.md) before you build on it.

**It is for** issuers of unique items, and for developers of wallets, indexers and venues that
handle them.

**It is not for** several equal copies held as one balance: use an ordinary token instrument. It has
no marketplace listings or escrow. An item can state a royalty and an end date, but the ledger
enforces neither. The specification has a
[table of use cases](docs/specification/cip-0133.md#10-use-cases-informative) and a list of what is
[out of scope](docs/specification/cip-0133.md#scope).

## Choose your path

| You want to                                                       | Start with                                                                            |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| Issue items with the reference implementation                     | The [quickstart](#quickstart), then [docs/issuing.md](docs/issuing.md)                |
| Set up a registry on a running ledger or on DevNet                | [docs/deploying.md](docs/deploying.md)                                                |
| Build an application on it, by example                            | The [equity certificate example](examples/equity-certificate/README.md)               |
| Write your own templates, or change the reference                 | [docs/implementing.md](docs/implementing.md)                                          |
| Build a wallet, an indexer or a verifier, or ask a wallet to sign | [docs/wallets.md](docs/wallets.md), and the [TypeScript reader](nft-reader/README.md) |
| Run a registry server                                             | [reference-registry/README.md](reference-registry/README.md)                          |
| Compare with ERC-721, or move from it                             | [docs/erc721.md](docs/erc721.md)                                                      |

## Quickstart

You need Linux or macOS, Node.js 24, a JDK (21 or later), `git` and `curl`.

```bash
git clone https://github.com/Fairmint/canton-nft-profile.git
cd canton-nft-profile
npm ci
npm run install-dpm-sdks   # the Daml SDK, into ~/.dpm; checks its SHA-256
npm run build              # fetches the token-standard DARs, then builds every package
cd generated/build/NftProfileQuickstart
PATH="$HOME/.dpm/bin:$PATH" dpm test
```

The last command runs [`Quickstart.daml`](examples/quickstart/daml/Quickstart.daml) on a ledger in
memory and prints `quickstart: ok`. The script goes through the life of an item. Its main steps:

**1. Set up a registry.** The gallery proposes the rules of its registry. An independent operator
approves, which creates them. The operator's signature on every item shows that the gallery did not
create it outside these rules.

```haskell
approval <- submit operator $ exerciseCmd proposalCid NftRulesProposal_Approve with operator
let Some rulesCid = approval.rulesCid
```

**2. Offer an item.** Nobody gets an item without consent: Alice receives an offer.

```haskell
let poster = NftItem with
      instrumentId = nftInstrumentId gallery "posters" "1"
      meta = Metadata (TextMap.fromList [(nftNameKey, "Poster 1")])
      nft = NftView with
        mode = NftMode_Transferable
        uniqueness = Some NftUniqueness_Policy
        revocable = Some False
        supersedes = None
offerCid <- submit gallery $ exerciseCmd rulesCid NftRules_OfferMint with
  receiver = basicAccount alice
  item = poster
  collectionCid = None
  requestedAt = now
  executeBefore = tomorrow
  reason = "Launch"
  preapprovalCid = None
```

**3. Accept it.** Alice uses the token standard's own choice, so her wallet needs to know nothing
about this package. The registry gives the wallet a copy of the rules contract (`disclose`) and a
context that names it.

```haskell
submit (actAs alice <> disclose rulesDisclosure) $
  exerciseCmd offerCid TransferInstruction_Accept with
    actors = [alice]
    extraArgs = contextNaming rulesCid
```

The script then transfers the poster to Bob, changes its content, burns it, issues two soulbound
badges in one batch and revokes one. To start your own project from it, see
[examples/quickstart](examples/quickstart/README.md).

## Packages and package ids

A Daml package is compiled to a DAR file. Its package id is a hash of its content, so the id shows
that a contract runs exactly this code.

| Directory               | What it is                                                                                                                                                                                                                  |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `NftProfileApi`         | The `Nft` interface (CIP-0133, section 8)                                                                                                                                                                                   |
| `NftProfileUtils`       | Helpers: ids, metadata, checks and events. No templates                                                                                                                                                                     |
| `NftProfileReference`   | The reference implementation: registry, items, transfers and settlement                                                                                                                                                     |
| `NftProfileConformance` | The conformance suite, a Daml Script library. Never uploaded to a ledger                                                                                                                                                    |
| `CredentialRecordApi`   | The `Credential` interface of the draft [Credentials Standard](https://github.com/canton-foundation/cips/pull/204), copied unchanged from Splice so that an item can also be a credential. The packages above do not use it |
| `reference-registry`    | The registry server, in TypeScript. It answers the token standard's HTTP API                                                                                                                                                |
| `nft-reader`            | The reader, in TypeScript. It decodes items from the JSON Ledger API and says whether a wallet may offer a transfer                                                                                                         |
| `Test`, `examples`      | The tests, the quickstart and the equity certificate example                                                                                                                                                                |

The two interface packages have a `fairmint-placeholder-` prefix until Splice, the project that
maintains the token standard, publishes its own packages under the final names. The prefix keeps the
two apart on a participant. The `Nft` placeholder has the types and the choice of CIP-0133, section
8; some of its comments are from an earlier draft of the CIP. An item's contract implements the
interface packages that its template names. So an item on the placeholder does not show the final
interface until its registry moves it to a template version that implements that one too.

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

To upload the reference to a participant, take the DARs from a
[release](https://github.com/Fairmint/canton-nft-profile/releases) and compare `sha256sum *.dar`
with this table. Or build them: they are then in `generated/build/*/.daml/dist/`, and
`npm run check:package-ids` compares them. The same table is in
[`released-packages.json`](released-packages.json), and [CHANGELOG.md](CHANGELOG.md) says what
changed.

## What the ledger enforces, and what it does not

This describes the code of the reference. It is not a warranty.

- **Consent.** No choice of the reference puts an item into an account that did not agree to it, for
  the item or in advance.
- **Custody.** If an item is not revocable, its owner signs it, and the ledger refuses to move or
  burn it without the owner. The registry can take back a revocable item alone.
- **Content.** The registry can replace the content of any unlocked item without the owner.
- **Soulbound items** cannot be transferred or settled. An item always moves whole.
- **Uniqueness** is enforced by the ledger only in collections that declare it.
- **These rules assume an independent operator.** The registry and all its operators together can
  create contracts outside these rules. With no operator, the registry can do so alone.
- **The registry server is off-ledger.** It decides what it lists and answers. It cannot move an
  item.

[TRUST-BOUNDARY.md](TRUST-BOUNDARY.md) has the details, and names the code behind each statement.

## Conformance

The conformance suite runs named checks against the choices of any implementation and reports each
as passed, failed, warning or skipped. The reference passes it for transferable and soulbound items,
each revocable and not revocable, and for enforced uniqueness.
[docs/implementing.md](docs/implementing.md#run-the-conformance-suite) shows how to run it against
yours. It tests what happens on the ledger: not the registry server, and not whether other code can
create an item.

## Build and test

```bash
npm ci
npm run install-dpm-sdks
npm run lint:daml          # deletes the built DARs, so run it before the build
npm run build
npm run check:package-ids  # compares the DARs with the table above
npm test                   # builds again, then runs every Daml test
(cd reference-registry && npm ci && npm run typecheck && npm test)
(cd nft-reader && npm ci && npm run typecheck && npm test)
```

Built DARs are in `generated/build/<package>/.daml/dist/`. The token-standard DARs come from
[canton-network/splice](https://github.com/canton-network/splice) at the commit in
[`splice-dars.json`](splice-dars.json), with their SHA-256 checked.

Other tests need a local Canton network in Docker: see the
[registry server's tests](reference-registry/README.md#tests) and the
[end-to-end evidence run](docs/evidence-run.md).

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Report a vulnerability as [SECURITY.md](SECURITY.md) says,
not in a public issue. [MAINTAINERS.md](MAINTAINERS.md) describes how a version is released.

## License

The code is licensed under the [Apache License 2.0](LICENSE). See [NOTICE](NOTICE) for attribution.
