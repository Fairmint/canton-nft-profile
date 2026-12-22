## What and why

<!-- What changes, and what problem it solves. Link the issue or the CIP-0133 discussion. -->

## Checks

- [ ] `npm run lint:daml`, `npm run build`, `npm run check:package-ids` and `npm test` pass.
- [ ] In `reference-registry` and `nft-reader`, `npm run typecheck` and `npm test` pass, if they
      changed.
- [ ] A test covers every behaviour that changed, and a mutant covers every new conformance check.
- [ ] No field of a released type is reordered or removed, and new fields are optional and appended.
- [ ] No real party ids, account data, tokens or personal data are included.

Do not report a vulnerability here. See `SECURITY.md`.
