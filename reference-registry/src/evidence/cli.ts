// SPDX-License-Identifier: Apache-2.0

/**
 * Command line of the evidence runner and the reviewer-pack verifier. Configuration comes from the environment (see the
 * README); progress goes to stderr.
 *
 * - `node src/evidence/cli.ts plan`: reads what a run would do (the packages and the synchronizer it would be pinned to,
 *   the rules it would reuse or create, the collections it would declare), writes that plan as JSON, and exits with 1
 *   when a run would stop before writing. It writes nothing to the ledger.
 * - `node src/evidence/cli.ts run [--out <file>]`: runs the evidence flow and writes the report as JSON.
 * - `node src/evidence/cli.ts verify <report-or-pack.json> [--json]`: verifies the reviewer pack, prints the report and
 *   exits with 1 when an item fails.
 */

import { readFile, type FileHandle } from 'node:fs/promises';

import { JsonApiLedger } from '../ledger.ts';
import { Registry } from '../registry.ts';
import { loadEvidenceCliConfig, openOutput, parseRunArgs } from './config.ts';
import { inProcessRegistry } from './in-process.ts';
import { httpRegistry } from './registry-client.ts';
import { planEvidence, runEvidence } from './runner.ts';
import { formatVerificationReport, parseReviewerPack, verifyReviewerPack } from './verify.ts';

const USAGE = 'usage: node src/evidence/cli.ts plan | run [--out <file>] | verify <report-or-pack.json> [--json]';

async function plan(args: string[]): Promise<number> {
  if (args.length > 0) throw new Error(`plan: unexpected argument ${args[0]}`);
  const config = loadEvidenceCliConfig('run', process.env);
  if (config.parties === undefined) throw new Error('no parties');
  const result = await planEvidence({
    ledgerApiUrl: config.ledgerApiUrl,
    auth: config.auth,
    parties: config.parties,
    ...(config.collections !== undefined && { collections: config.collections }),
  });
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  for (const problem of result.problems) console.error(`not ready: ${problem}`);
  return result.ready ? 0 : 1;
}

async function run(args: string[]): Promise<number> {
  // Everything the command line and the environment say is checked before the first ledger call: the run mints items.
  const { out } = parseRunArgs(args);
  const output = out === undefined ? undefined : await openOutput(out);
  try {
    return await runAndReport(output, out);
  } finally {
    await output?.close();
  }
}

async function runAndReport(output: FileHandle | undefined, out: string | undefined): Promise<number> {
  const config = loadEvidenceCliConfig('run', process.env);
  if (config.parties === undefined) throw new Error('no parties');
  const registry =
    config.registryUrl !== undefined
      ? httpRegistry(config.registryUrl)
      : inProcessRegistry(
          new Registry({
            ledger: new JsonApiLedger({
              url: config.ledgerApiUrl,
              adminParty: config.parties.admin,
              ...(config.adminCredentials?.token !== undefined && { token: config.adminCredentials.token }),
            }),
            adminParty: config.parties.admin,
            operators: [config.parties.operator],
          })
        );
  const report = await runEvidence({
    ledgerApiUrl: config.ledgerApiUrl,
    auth: config.auth,
    parties: config.parties,
    registry,
    ...(config.collections !== undefined && { collections: config.collections }),
    log: (line) => console.error(line),
  });
  const json = `${JSON.stringify(report, null, 2)}\n`;
  if (output === undefined) process.stdout.write(json);
  else {
    // writeFile keeps writing until the whole report is stored; the file was opened for append, so after the truncate
    // it lands at offset 0.
    await output.truncate(0);
    await output.writeFile(json);
    console.error(`evidence written to ${out}`);
  }
  return 0;
}

async function verify(args: string[]): Promise<number> {
  const file = args.find((arg) => !arg.startsWith('--'));
  if (file === undefined) throw new Error(USAGE);
  const config = loadEvidenceCliConfig('verify', process.env);
  if (config.verifier === undefined) throw new Error('no verifier');
  const pack = parseReviewerPack(JSON.parse(await readFile(file, 'utf8')));
  const report = await verifyReviewerPack(pack, {
    ledgerApiUrl: config.ledgerApiUrl,
    auth: config.auth,
    verifier: config.verifier,
    ...(config.expectedAdmin !== undefined && { expectedAdmin: config.expectedAdmin }),
    ...(config.requiredSignatories !== undefined && { requiredSignatories: config.requiredSignatories }),
    ...(config.acceptedPackageIds !== undefined && { acceptedPackageIds: config.acceptedPackageIds }),
  });
  process.stdout.write(
    args.includes('--json') ? `${JSON.stringify(report, null, 2)}\n` : formatVerificationReport(report)
  );
  return report.passed ? 0 : 1;
}

const [command, ...rest] = process.argv.slice(2);
try {
  if (command === 'plan') process.exitCode = await plan(rest);
  else if (command === 'run') process.exitCode = await run(rest);
  else if (command === 'verify') process.exitCode = await verify(rest);
  else {
    console.error(USAGE);
    process.exitCode = 2;
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
