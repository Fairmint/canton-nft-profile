# Contributing

Thank you for helping improve the Canton NFT Profile packages. Issues and pull requests are welcome.
Report a vulnerability privately, as [`SECURITY.md`](SECURITY.md) says.

## Where changes land

This repository is published from Fairmint's internal Daml repository, which stays the source of
truth. Nothing here is synced back automatically, so a pull request to this repository is a
proposal. If it is accepted, the change is made there and reaches this repository with a later
export.

## Before you open a pull request

- A change to the profile itself (the `Nft` interface, instrument ids, metadata keys) belongs in
  CIP-0133.
- A change to an interface package (`NftProfileApi`, `CredentialRecordApi`) changes its package id,
  and every implementation then has to be rebuilt against it.
- Daml upgrades need the fields of a released serializable type to stay in place, and new ones to be
  optional and appended.
- Avoid `getTime` in a choice or in an interface method. A transaction that reads the current ledger
  time must reach the network close to that time, and
  [CIP-0056](https://github.com/canton-foundation/cips/blob/main/cip-0056/cip-0056.md) asks
  registries to allow up to 24 hours between preparing a transaction and submitting it, for users
  who sign offline. Compare with a deadline instead: `isLedgerTimeLT` and `isLedgerTimeGE` from
  `DA.Time` limit the transaction only by that deadline. `getTime` in a Daml Script test is fine.
- Add a Daml Script test in `Test/` for a behaviour you change. For a new conformance check, add a
  mutant in `Test/daml/NftConformance/TestSuiteMutants.daml`, to show that the suite refuses an
  implementation that breaks it.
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
  version another package id or another DAR. That is expected for a proposed change.

The build and CI use
[`@fairmint/canton-dev-tools`](https://www.npmjs.com/package/@fairmint/canton-dev-tools) to fetch
the Splice DARs, prepare `generated/build/` and run LocalNet. It is not part of any DAR.

## Versioning

**Only the latest version is maintained.** Earlier versions get no fixes, and a later version can
change anything, including the helper functions, the suite's checks and the server's API.

What Daml itself fixes:

- A package id is derived from the package's content. `released-packages.json` lists the id and the
  DAR's SHA-256 of each version.
- Wallets and registries work together only if they use the same interface package id.
- Under Daml's upgrade rules, a version of a package can add optional fields, choices and templates,
  but cannot remove or reorder fields. A change that those rules do not allow needs a new package
  name (`-v02` instead of `-v01`), and contracts do not move to it by themselves.

## License

By contributing you agree that your contributions are licensed under the
[Apache License 2.0](LICENSE).
