# Maintainers

Notes for the people who maintain this repository.

## Repository settings

Recommended settings:

- [ ] Private vulnerability reporting is enabled. [`SECURITY.md`](SECURITY.md) depends on it.
- [ ] Default workflow permissions: read repository contents only. Workflows cannot create or
      approve pull requests. Only the last job of the release workflow asks for more, to publish.
- [ ] Fork pull requests: require approval before their workflows run, for every outside
      contributor.
- [ ] `main` is protected: changes arrive by pull request with at least one approving review, and no
      force pushes or deletions.
- [ ] Tag creation is restricted to maintainers (a tag ruleset), so that release tags cannot be
      forged. The release workflow then cannot create a tag either: a maintainer pushes it.
- [ ] No organization secrets or variables are shared with the repository, and no organization-wide
      GitHub App installation reaches it. CI needs no secret.
- [ ] The environment `npm` exists, with required reviewers, and only the branch `main` can deploy
      to it. The workflow that publishes the reader runs in it.
- [ ] Every third-party action stays pinned by full commit SHA.

## Update this repository

1. Clone it, or pull `main` into a clean clone, and create a branch.
2. Run the export into that clone. It replaces every file and keeps `.git`. It refuses a clone with
   uncommitted changes, or with git-ignored files other than build output, such as a `.env`. Build
   output (`.daml`, `generated`, `libs`, `node_modules`, `dist` and the tarball in `nft-reader`) is
   deleted.
3. Review the diff, commit it and open a pull request.

## Release a version

1. Check that the new packages can upgrade the released ones. That check needs the released DARs, so
   it runs before the export, not in this repository's CI.
2. Check that [`released-packages.json`](released-packages.json) lists the new versions and that
   `npm run check:package-ids` passes. Mark the entries of the version with `"released": true`: from
   then on, `--update` refuses to change them.
3. Complete the version's section in [`CHANGELOG.md`](CHANGELOG.md).
4. Check that [`TRUST-BOUNDARY.md`](TRUST-BOUNDARY.md) names the new version and still describes the
   code: signatories, controllers, and what the server refuses.
5. Write the release's text in `release-notes/<version>.md`. The workflow adds the table of DARs.
6. When all of that is in `main`, start the workflow **Release**
   ([`release.yml`](.github/workflows/release.yml)) on `main`. It creates the tag. If the tag
   ruleset does not let it, push the tag to that commit instead.

Pushing the tag, or publishing a GitHub release that creates it, does the same. If a run fails
halfway, re-run it: it adds what is missing. The version is the newest one in `CHANGELOG.md`, and
its tag has a `v` in front (`v0.1.0`). The workflow runs all of CI, compares the DARs it built with
`released-packages.json`, and attaches them. A pull request that changes the release files runs
everything but the publishing.

## After a release

On a network where the packages are deployed, vet the new version on the participants of the
registry and its operators. When every participant that hosts one of the parties has it, remove the
vetting of the superseded version from the registry's and the operators' participants. Until then a
submitter can name the superseded version, and the ledger runs its choices.

## Publish the TypeScript reader

`nft-reader/` goes to npm as `@fairmint/canton-nft-profile-reader`, with its own version. The
workflow [`publish-nft-reader.yml`](.github/workflows/publish-nft-reader.yml) publishes it by npm
trusted publishing, so there is no npm token to keep.

Once, before the first version:

1. npm adds a trusted publisher only to a package that exists. A member of the npm organization
   `fairmint` who may create packages publishes an empty placeholder by hand, as version `0.0.0`,
   with `npm publish --access public`.
2. In `nft-reader/package.json`, remove `private`. Say in `nft-reader/README.md` that the package is
   on npm. `repository` already names this repository; npm provenance needs it to stay correct.
3. Bring that and the first version, as below, into `main` here.
4. Last, when the first version is ready to publish, add the trusted publisher in the package's
   settings on npm: GitHub Actions, this repository, the workflow `publish-nft-reader.yml`, the
   environment `npm`. Allow direct publishing (`npm publish`): by default npm allows only
   `npm stage publish`. Publish within 2 days: a trusted publisher
   [expires](https://docs.npmjs.com/trusted-publishers) if its first publish has not succeeded by
   then. If it has expired, delete it, add it again and publish.

For each version:

1. Set the version in `nft-reader/package.json`, refresh the lockfile and complete
   [`CHANGELOG.md`](CHANGELOG.md).
2. When that is in `main`, start the workflow on `main` with the version, and approve the
   deployment. It refuses a private package, another version than the package's, a prerelease such
   as `1.0.0-rc.1`, and a `repository` that is not this one.

Make the edits to files where the export takes them from, and
[update this repository](#update-this-repository). An edit made only here is lost at the next
export.
