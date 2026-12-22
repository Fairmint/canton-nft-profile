# End-to-end evidence run

[`reference-registry/src/evidence/`](../reference-registry/src/evidence) holds a script that shows
three behaviours of the reference package on a ledger, using only a generic token-standard wallet:

- a holder accepts a mint offer,
- a holder transfers a transferable item, and the receiver accepts it,
- the transfer of a soulbound item is refused, by the registry's API and by the ledger.

It writes a JSON report with the update id of every step. It also writes a reviewer pack: the
created-event blobs of the items. A reviewer cannot see the private transactions, so a second script
verifies each item with `Nft_PublicFetch` as a party with no stake in it (profile CIP, section 9).
See
[`reference-registry/README.md`](../reference-registry/README.md#milestone-1-evidence-and-the-reviewer-pack)
for the steps, the report and the configuration.

## Run it on LocalNet from a clean checkout

LocalNet is a Canton network on your own computer. Docker is required, with room for the LocalNet
images. [CONTRIBUTING.md](../CONTRIBUTING.md#requirements) lists the other requirements and says
what `localnet:start` changes on your computer.

```bash
npm ci
npm run install-dpm-sdks
npm run build             # builds the NftProfileReference-v01 DAR the test uploads
npm run localnet:start    # first start takes several minutes
cd reference-registry
npm ci
FAIRMINT_TEST_EVIDENCE_OUT=evidence.json npm run test:localnet
```

The LocalNet test allocates fresh parties, uploads the DAR, starts the registry server, runs the
evidence flow twice (the second run reuses the rules and collections) and verifies the reviewer
pack. `evidence.json` is the report of the second run. To run the scripts against parties you
allocated yourself, use `npm run evidence` and `npm run evidence:verify` in `reference-registry`.

## What the run does not show

All five parties (a registry, an operator, holder A, holder B and a verifier) are on one participant
and act through one ledger user. The run shows that the ledger enforces each party's authority: each
step acts as one party, and the ledger checks that party against the contract's signatories and the
choice's controllers. It does not show separate wallets on separate nodes. The LocalNet wallet test
of the registry server can place the holders on a second participant (see
[`reference-registry/README.md`](../reference-registry/README.md#tests)).

Fairmint has also run the script on Canton DevNet, against its own participant and with five test
parties. The report of that run is not in this repository. The LocalNet run is the one that you can
repeat.
