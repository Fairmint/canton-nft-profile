// SPDX-License-Identifier: Apache-2.0

/**
 * Collect what a release publishes: the DARs CI built, and the release's text.
 *
 * Usage, in the workflow `release.yml`: `node scripts/prepare-release.mjs <built DARs> <output directory>`. It writes
 * `dars/` and `notes.md`, and gives the workflow the tag.
 *
 * The version is the newest section of `CHANGELOG.md`. Its text is `release-notes/<version>.md`, with a table of the
 * DARs added. The files must be those of `released-packages.json`, each entry marked `"released": true`. A release is
 * always of a commit on `main`: a pushed tag must be the version's, and a release started by hand must not have one
 * yet, except on the same commit, where an earlier run stopped halfway.
 */

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

/** The packages whose version is the release's (`CHANGELOG.md`). The others have a number of their own. */
const VERSIONED = ['NftProfileUtils-v01', 'NftProfileReference-v01'];

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();

/** Why the commit this workflow run is for cannot be released as `tag`. A pull request releases nothing. */
function refProblems(tag) {
  const { GITHUB_EVENT_NAME: event, GITHUB_REF: ref } = process.env;
  if (event === 'pull_request') return [];
  if (event === 'workflow_dispatch') {
    if (ref !== 'refs/heads/main') return [`start the workflow on main, not on ${ref}`];
    if (git('tag', '--list', tag) === '' || git('rev-parse', `${tag}^{commit}`) === git('rev-parse', 'HEAD')) return [];
    return [`${tag} exists already, on another commit`];
  }
  if (ref !== `refs/tags/${tag}`) return [`CHANGELOG.md is at ${tag}, but the workflow runs for ${ref}`];
  try {
    git('merge-base', '--is-ancestor', 'HEAD', 'origin/main');
  } catch {
    return [`${tag} is not a commit of main`];
  }
  return [];
}

function main([builtDir, outDir]) {
  if (!builtDir || !outDir) throw new Error('Usage: prepare-release.mjs <built DARs> <output directory>');
  const version = /^## (\d+\.\d+\.\d+)$/m.exec(readFileSync('CHANGELOG.md', 'utf8'))?.[1];
  if (!version) throw new Error('CHANGELOG.md has no section of a version');
  const tag = `v${version}`;
  const problems = refProblems(tag);

  const { packages } = JSON.parse(readFileSync('released-packages.json', 'utf8'));
  const dars = [];
  for (const name of new Set(packages.map((entry) => entry.name))) {
    // CI compared the DARs with the list, so each package has an entry of the version that was built.
    const built = packages
      .filter((entry) => entry.name === name)
      .map((entry) => ({ ...entry, file: `${name}-${entry.version}.dar` }))
      .map((entry) => ({ ...entry, source: path.join(builtDir, name, '.daml', 'dist', entry.file) }))
      .filter(({ source }) => existsSync(source));
    if (built.length !== 1)
      problems.push(`${name}: ${built.length} built DARs have an entry in released-packages.json`);
    for (const entry of built) {
      const bytes = readFileSync(entry.source);
      if (createHash('sha256').update(bytes).digest('hex') !== entry.darSha256) {
        problems.push(`${entry.file} is not the DAR in released-packages.json`);
      }
      if (VERSIONED.includes(name) && entry.version !== version) {
        problems.push(`${entry.file} is not of version ${version}, the newest in CHANGELOG.md`);
      }
      if (!entry.released) problems.push(`${entry.file} is not marked as released in released-packages.json`);
      dars.push({ ...entry, bytes });
    }
  }

  const notesFile = path.join('release-notes', `${version}.md`);
  if (!existsSync(notesFile)) problems.push(`${notesFile} does not exist`);
  if (problems.length > 0) {
    throw new Error(`${tag} cannot be released:\n${problems.map((problem) => `  - ${problem}`).join('\n')}`);
  }

  const notes = `${readFileSync(notesFile, 'utf8').trim()}

## DARs

GitHub Actions built these files from this tag. Compare a download with \`sha256sum *.dar\`, or
[build them yourself](https://github.com/Fairmint/canton-nft-profile/blob/${tag}/README.md#build-and-test).

| File | Package id | SHA-256 | Daml SDK |
| --- | --- | --- | --- |
${dars.map((dar) => `| \`${dar.file}\` | \`${dar.packageId}\` | \`${dar.darSha256}\` | ${dar.sdkVersion} |`).join('\n')}
`;
  mkdirSync(path.join(outDir, 'dars'), { recursive: true });
  for (const { file, bytes } of dars) writeFileSync(path.join(outDir, 'dars', file), bytes);
  writeFileSync(path.join(outDir, 'notes.md'), notes);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `tag=${tag}\n`);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `# ${tag}\n\n${notes}`);
  console.log(`${tag}: ${dars.map(({ file }) => file).join(', ')}`);
}

try {
  main(process.argv.slice(2));
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}
