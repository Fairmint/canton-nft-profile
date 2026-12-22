# Security

## Report a vulnerability

Report it privately through GitHub: open the **Security** tab of this repository and choose **Report
a vulnerability**. Only the maintainers see the report. Do not open a public issue or pull request
for it, and do not include real party ids, tokens or personal data.

Say which package and version is affected, what an attacker can do, and how to reproduce it. A
failing Daml Script test is the best reproduction. The maintainers answer in the private report and
publish a security advisory with the fix.

## Supported versions

Fixes go into the next version of a package. Only the latest version listed in
[`CHANGELOG.md`](CHANGELOG.md) is supported.

## What counts as a vulnerability

A vulnerability is behaviour that breaks a guarantee this repository states. Examples:

- an item moves, burns or changes owner without the authority that the reference requires for it;
- an item can be duplicated, split, or issued again in a collection with enforced uniqueness;
- the registry server confirms that a withheld item exists;
- the conformance suite accepts an implementation that breaks a rule the suite says it checks.

[`TRUST-BOUNDARY.md`](TRUST-BOUNDARY.md) states what the ledger enforces and what rests on trust in
the registry and its operators. Something listed there as trust, or under its known limitations, is
not a vulnerability. If that document is wrong or unclear, please say so.

Report a vulnerability in Daml, Canton or Splice to its own project.
