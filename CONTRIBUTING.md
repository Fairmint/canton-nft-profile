# Contributing

Thank you for helping improve the Canton NFT Profile packages. Issues and pull requests are welcome.
Report a vulnerability privately, as [`SECURITY.md`](SECURITY.md) says.

## Where changes land

This repository is published from Fairmint's internal Daml repository, which stays the source of
truth. A maintainer re-implements an accepted outside contribution there, through a reviewed pull
request, and the change reaches this repository with the next export. Nothing here is synced back
automatically, so a pull request to this repository is a proposal, not the change itself.

## Before you open a pull request

- Discuss changes to the profile itself (the `Nft` interface, instrument ids, metadata keys, the
  conformance rules) on CIP-0133 first. This repository follows the CIP; it does not lead it.
- Keep the interface packages (`NftProfileApi`, `CredentialRecordApi`) stable. A change to an
  interface changes its package id, and every implementation must be rebuilt against it.
- Never reorder or remove a field of a serializable type in a released package: Daml upgrades
  require new fields to be optional and appended.
- Do not call `getTime` in a choice or in an interface method. A transaction that reads the current
  ledger time must reach the network close to that time, and
  [CIP-0056](https://github.com/canton-foundation/cips/blob/main/cip-0056/cip-0056.md) asks
  registries to allow up to 24 hours between preparing a transaction and submitting it, for users
  who sign offline. Compare with a deadline instead: `isLedgerTimeLT` and `isLedgerTimeGE` from
  `DA.Time` limit the transaction only by that deadline. `getTime` in a Daml Script test is fine.
- Add or update a Daml Script test in `Test/` for every behaviour you change, and a mutant in
  `Test/daml/NftConformance/TestSuiteMutants.daml` for every new conformance check, to show that the
  suite refuses an implementation that breaks it.
- Do not put real party ids, account data or other personal data in code, tests, commits or issues.

## Requirements

- Linux or macOS, on amd64 or arm64. On Windows use WSL2, which is not tested.
- Node.js 24, `git` and `curl`.
- A JDK, version 21 or later.
- The Daml Package Manager (`dpm`). `npm run install-dpm-sdks` installs it under `~/.dpm`.
- For LocalNet only: Docker with Compose v2.

`npm run localnet:start` starts a local Canton network. It may use `sudo` to add host names to
`/etc/hosts` and, if Docker is missing, to install Docker.

## Checks

Run these before you push. CI runs the same:

```bash
npm ci
npm run install-dpm-sdks
npm run lint:daml
npm run build
npm run check:package-ids
npm test
(cd reference-registry && npm ci && npm run typecheck && npm test)
(cd reference-registry/wallets/da-wallet-sdk && npm ci && npm run typecheck)
(cd nft-reader && npm ci && npm run typecheck && npm test && npm run build)
```

- `npm ci` installs exactly what the committed `package-lock.json` files pin.
- `npm run install-dpm-sdks` downloads each Daml SDK release and checks its SHA-256 against
  [`dpm-sdks.sha256`](dpm-sdks.sha256) before it runs anything from it.
- `lint:daml`, `build` and `test` each delete `generated/build/` and create it again. `lint:daml`
  builds no DARs, so run it before `build`.
- `npm run check:package-ids` compares the DARs you built with
  [`released-packages.json`](released-packages.json). It fails when your change gives a listed
  version another package id or another DAR. That is expected for a proposed change. Say so in the
  pull request: the maintainers choose the new version.

The build and CI use
[`@fairmint/canton-dev-tools`](https://www.npmjs.com/package/@fairmint/canton-dev-tools) to fetch
the Splice DARs, prepare `generated/build/` and run LocalNet. It is not part of any DAR.

## Versioning

- **Package ids.** Every build of a Daml package has an id derived from its content.
  `released-packages.json` lists the id and the DAR's SHA-256 of each version. A released version
  never changes.
- **Interface packages** (`NftProfileApi`, `CredentialRecordApi`) are frozen. Wallets and registries
  work together only if they use the same interface package id.
- **The number in the package version** (`0.1.0`) rises with every release. Under Daml's smart
  contract upgrades, a later version of `NftProfileReference-v01` can read the contracts of an
  earlier one, if their data passes its checks. A later version may add optional fields, choices and
  templates. It may not remove or reorder fields.
- **The suffix in the package name** (`-v01`) changes only for a change that upgrades do not allow.
  A `-v02` package is a new package: contracts do not move to it by themselves.
- **`NftProfileUtils-v01`** has no templates or serializable types, so each version can replace
  another.
- **`NftProfileConformance-v01`** and the tests are never uploaded to a ledger. A new version may
  check more than the one before.

Maintainers run Daml's upgrade check against the released DARs before a release. This repository's
CI does not run it.

## License

By contributing you agree that your contributions are licensed under the
[Apache License 2.0](LICENSE).
