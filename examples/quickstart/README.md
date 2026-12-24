# Quickstart

One Daml Script, [`daml/Quickstart.daml`](daml/Quickstart.daml), that uses the reference
implementation from start to end. Read it from top to bottom. It:

1. sets up a registry with an independent operator (steps 1 and 2);
2. offers a transferable poster, which Alice accepts and transfers to Bob (3 to 6);
3. updates the poster's content, and lets Bob burn it (7 and 8);
4. declares a second collection and offers two soulbound badges in one batch (9 and 10);
5. lets one receiver accept and the other reject, and revokes a badge (11 and 12).

## Run it

From the root of the repository, after `npm run build`:

```bash
cd generated/build/NftProfileQuickstart
PATH="$HOME/.dpm/bin:$PATH" dpm test
```

The script passes if the output says `quickstart: ok`. A long coverage report follows that line, so
look above it. `npm test` at the root runs the script too.

## Start your own project from it

Copy this directory and the DARs (compiled Daml packages) that [`daml.yaml`](daml.yaml) names. From
the directory that holds your clone:

```bash
cp -r canton-nft-profile/examples/quickstart my-registry
mkdir my-registry/dars
cp canton-nft-profile/generated/build/*/.daml/dist/*.dar my-registry/dars/
cp canton-nft-profile/libs/splice/daml/dars/*.dar my-registry/dars/
cd my-registry
sed -i.bak -E 's#^  - \.\./\.\./.*/([^/]+\.dar)$#  - dars/\1#' daml.yaml
PATH="$HOME/.dpm/bin:$PATH" dpm test
```

The `sed` line points the `data-dependencies` at the copied DARs. Keep the `sdk-version`: Daml
Script code must be built with the same SDK as the packages it uses.

This example is one package of scripts, with no templates of its own. If you add templates, put them
in a package of their own, without `daml-script`, so that you can deploy it.

To issue the same items on a running ledger, with a server for wallets, follow
[docs/deploying.md](../../docs/deploying.md).
