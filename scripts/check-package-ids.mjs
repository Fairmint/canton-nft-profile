// SPDX-License-Identifier: Apache-2.0

/**
 * Compare the built DARs with `released-packages.json`, the list of released package ids and DAR hashes.
 *
 * Usage, at the repository root after `npm run build`:
 *
 * - `npm run check:package-ids` fails if a built DAR differs from its entry, or has none.
 * - `npm run check:package-ids -- --update` writes the entries of the built DARs instead. It refuses to change an entry
 *   marked `"released": true`.
 *
 * `--file <path>` names another list. The list decides which packages are checked: for each package name in it, the DAR
 * built from the current source must have an entry of the same version, with the same package id and SHA-256. Entries
 * of other versions cannot be rebuilt from the current source, so they are only counted. An entry with `"released":
 * true` must never change: raise the package version instead.
 *
 * The package id is the hash in the name of the DAR's main DALF, as the DAR's manifest names it.
 */

import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { inflateRawSync } from 'node:zlib';

const BUILD_DIR = path.join('generated', 'build');
const MANIFEST = 'META-INF/MANIFEST.MF';

/** The content of one file of a zip archive. A DAR is a zip. */
function readZipEntry(zip, name) {
  // The end-of-central-directory record is the last record, before an optional comment.
  const end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (end === -1) throw new Error('not a zip archive');
  const count = zip.readUInt16LE(end + 10);
  let offset = zip.readUInt32LE(end + 16);
  if (count === 0xffff || offset === 0xffffffff) throw new Error('zip64 archives are not supported');
  for (let i = 0; i < count; i++) {
    if (zip.readUInt32LE(offset) !== 0x02014b50) throw new Error('damaged zip archive');
    const method = zip.readUInt16LE(offset + 10);
    const compressedSize = zip.readUInt32LE(offset + 20);
    const nameLength = zip.readUInt16LE(offset + 28);
    const extraLength = zip.readUInt16LE(offset + 30);
    const commentLength = zip.readUInt16LE(offset + 32);
    const localHeader = zip.readUInt32LE(offset + 42);
    if (zip.toString('utf8', offset + 46, offset + 46 + nameLength) === name) {
      // The local header repeats the name and has an extra field of its own length.
      const start = localHeader + 30 + zip.readUInt16LE(localHeader + 26) + zip.readUInt16LE(localHeader + 28);
      const data = zip.subarray(start, start + compressedSize);
      if (method === 0) return data;
      if (method === 8) return inflateRawSync(data);
      throw new Error(`${name}: unsupported compression method ${method}`);
    }
    offset += 46 + nameLength + extraLength + commentLength;
  }
  throw new Error(`the archive has no ${name}`);
}

/** The id of a DAR's main package. */
function mainPackageId(dar) {
  // Manifest lines are wrapped at 72 bytes; a continuation line starts with a space.
  const manifest = readZipEntry(dar, MANIFEST)
    .toString('utf8')
    .replace(/\r?\n /g, '');
  const mainDalf = /^Main-Dalf: *(.+?)\r?$/m.exec(manifest)?.[1];
  const id = /-([0-9a-f]{64})\.dalf$/.exec(mainDalf ?? '')?.[1];
  if (!id) throw new Error(`${MANIFEST} names no main DALF with a package id`);
  return id;
}

/** The entry of the DAR built from the current source of package `name`. */
function builtEntry(name) {
  const damlYamlPath = path.join(BUILD_DIR, name, 'daml.yaml');
  if (!existsSync(damlYamlPath)) throw new Error(`${name} is not built: run npm run build`);
  const damlYaml = readFileSync(damlYamlPath, 'utf8');
  const field = (key) => new RegExp(`^${key}: *["']?([^\\s"']+)`, 'm').exec(damlYaml)?.[1];
  const version = field('version');
  const sdkVersion = field('sdk-version');
  if (!version || !sdkVersion) throw new Error(`${damlYamlPath} names no version or no sdk-version`);
  const darPath = path.join(BUILD_DIR, name, '.daml', 'dist', `${name}-${version}.dar`);
  if (!existsSync(darPath)) throw new Error(`${darPath} does not exist: run npm run build`);
  const dar = readFileSync(darPath);
  return {
    name,
    version,
    packageId: mainPackageId(dar),
    darSha256: createHash('sha256').update(dar).digest('hex'),
    sdkVersion,
  };
}

function main(args) {
  const update = args.includes('--update');
  const fileIndex = args.indexOf('--file');
  const file = fileIndex === -1 ? 'released-packages.json' : args[fileIndex + 1];
  const known = args.filter((arg, i) => arg === '--update' || arg === '--file' || (i > 0 && args[i - 1] === '--file'));
  if (!file || known.length !== args.length) {
    throw new Error('Usage: check-package-ids.mjs [--update] [--file <released-packages.json>]');
  }

  const list = JSON.parse(readFileSync(file, 'utf8'));
  const names = [...new Set(list.packages.map(({ name }) => name))];
  const problems = [];
  for (const name of names) {
    const built = builtEntry(name);
    const label = `${name} ${built.version}`;
    const index = list.packages.findIndex((entry) => entry.name === name && entry.version === built.version);
    const entry = list.packages[index];
    const differences = ['packageId', 'darSha256', 'sdkVersion'].filter((key) => entry?.[key] !== built[key]);
    if (differences.length === 0) {
      console.log(`${label}: ${built.packageId}`);
    } else if (update && entry?.released) {
      problems.push(`${label} is released, so its entry cannot change: undo the change or raise the version`);
    } else if (update) {
      if (entry) list.packages[index] = built;
      // A new version goes after the package's other versions.
      else list.packages.splice(list.packages.findLastIndex((other) => other.name === name) + 1, 0, built);
      console.log(`${label}: ${entry ? 'changed' : 'added'}, now ${built.packageId}`);
    } else if (!entry) {
      problems.push(`${label} has no entry in ${file}`);
    } else {
      for (const key of differences) {
        problems.push(`${label}: ${key} is ${built[key]} in the built DAR, but ${entry[key]} in ${file}`);
      }
    }
  }

  if (update) {
    if (problems.length > 0) {
      throw new Error(`${file} was not changed:\n${problems.map((problem) => `  - ${problem}`).join('\n')}`);
    }
    writeFileSync(file, `${JSON.stringify(list, null, 2)}\n`);
    return;
  }
  if (problems.length > 0) {
    throw new Error(
      `The built DARs do not match ${file}:\n${problems.map((problem) => `  - ${problem}`).join('\n')}\n` +
        'If the version is released, undo the change or raise the version. Otherwise run npm run check:package-ids -- --update.'
    );
  }
  const others = list.packages.length - names.length;
  console.log(`${names.length} built DARs match ${file} (${others} entries of other versions not checked)`);
}

try {
  main(process.argv.slice(2));
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}
