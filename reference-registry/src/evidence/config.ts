// SPDX-License-Identifier: Apache-2.0

import { open, type FileHandle } from 'node:fs/promises';

import type { Party } from '../daml.ts';
import { staticAuth, type AuthProvider, type LedgerCredentials } from './ledger-client.ts';
import type { EvidenceParties } from './runner.ts';

/** What the command line reads from the environment; see the README for each variable. */
export interface EvidenceCliConfig {
  ledgerApiUrl: string;
  auth: AuthProvider;
  /** The admin's credentials, for an in-process registry that reads the ledger as the admin. */
  adminCredentials?: LedgerCredentials;
  registryUrl?: string;
  parties?: EvidenceParties;
  collections?: { transferable: string; soulbound: string };
  verifier?: Party;
  expectedAdmin?: Party;
  requiredSignatories?: Party[];
  acceptedPackageIds?: string[];
}

type Env = Record<string, string | undefined>;

function optional(env: Env, name: string): string | undefined {
  const value = env[name]?.trim();
  return value === undefined || value === '' ? undefined : value;
}

function required(env: Env, name: string): string {
  const value = optional(env, name);
  if (value === undefined) throw new Error(`${name} must be set`);
  return value;
}

/**
 * Credentials: `LEDGER_API_CREDENTIALS` (JSON: party id to `{ "userId", "token" }`) for credentials per party, or
 * `LEDGER_API_TOKEN` and `LEDGER_API_USER_ID` for one ledger user that acts as every party. Neither: no authentication.
 * The token values are read from the environment so that they never appear on a command line.
 */
export function authFromEnv(env: Env): { auth: AuthProvider; credentialsOf: (party: Party) => LedgerCredentials } {
  const perParty = optional(env, 'LEDGER_API_CREDENTIALS');
  const token = optional(env, 'LEDGER_API_TOKEN');
  const userId = optional(env, 'LEDGER_API_USER_ID');
  if (perParty !== undefined) {
    if (token !== undefined || userId !== undefined) {
      throw new Error('set LEDGER_API_CREDENTIALS, or LEDGER_API_TOKEN and LEDGER_API_USER_ID, not both');
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(perParty);
    } catch {
      throw new Error('LEDGER_API_CREDENTIALS is not JSON');
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      throw new Error('LEDGER_API_CREDENTIALS must map party ids to { "userId", "token" }');
    }
    const byParty: Record<string, LedgerCredentials> = {};
    for (const [party, value] of Object.entries(parsed)) {
      const entry = value as { userId?: unknown; token?: unknown };
      if (typeof entry !== 'object' || entry === null)
        throw new Error(`LEDGER_API_CREDENTIALS: ${party} is not an object`);
      byParty[party] = {
        ...(typeof entry.userId === 'string' && { userId: entry.userId }),
        ...(typeof entry.token === 'string' && { token: entry.token }),
      };
    }
    return {
      auth: staticAuth(byParty),
      credentialsOf: (party) => {
        const credentials = byParty[party];
        if (credentials === undefined) throw new Error(`LEDGER_API_CREDENTIALS: no credentials for ${party}`);
        return credentials;
      },
    };
  }
  const shared: LedgerCredentials = {
    ...(userId !== undefined && { userId }),
    ...(token !== undefined && { token }),
  };
  return { auth: () => shared, credentialsOf: () => shared };
}

/** Reads the configuration of `run` (with `parties`) or `verify` (with `verifier`). */
export function loadEvidenceCliConfig(command: 'run' | 'verify', env: Env): EvidenceCliConfig {
  const { auth, credentialsOf } = authFromEnv(env);
  const ledgerApiUrl = required(env, 'LEDGER_API_URL');
  if (command === 'run') {
    const parties: EvidenceParties = {
      admin: required(env, 'EVIDENCE_ADMIN_PARTY'),
      operator: required(env, 'EVIDENCE_OPERATOR_PARTY'),
      holderA: required(env, 'EVIDENCE_HOLDER_A_PARTY'),
      holderB: required(env, 'EVIDENCE_HOLDER_B_PARTY'),
    };
    if (new Set(Object.values(parties)).size !== 4) throw new Error('the four evidence parties must be distinct');
    const transferable = optional(env, 'EVIDENCE_TRANSFERABLE_COLLECTION');
    const soulbound = optional(env, 'EVIDENCE_SOULBOUND_COLLECTION');
    if ((transferable === undefined) !== (soulbound === undefined)) {
      throw new Error('set both EVIDENCE_TRANSFERABLE_COLLECTION and EVIDENCE_SOULBOUND_COLLECTION, or neither');
    }
    if (transferable !== undefined && transferable === soulbound) {
      throw new Error('the transferable and soulbound collections must differ');
    }
    const registryUrl = optional(env, 'REGISTRY_URL');
    return {
      ledgerApiUrl,
      auth,
      parties,
      ...(registryUrl !== undefined ? { registryUrl } : { adminCredentials: credentialsOf(parties.admin) }),
      ...(transferable !== undefined && soulbound !== undefined && { collections: { transferable, soulbound } }),
    };
  }
  const expectedAdmin = optional(env, 'EXPECTED_ADMIN_PARTY');
  const signatories = optional(env, 'REQUIRED_SIGNATORIES');
  const accepted = optional(env, 'ACCEPTED_PACKAGE_IDS');
  return {
    ledgerApiUrl,
    auth,
    verifier: required(env, 'VERIFIER_PARTY'),
    ...(expectedAdmin !== undefined && { expectedAdmin }),
    ...(signatories !== undefined && {
      requiredSignatories: signatories
        .split(',')
        .map((party) => party.trim())
        .filter((party) => party !== ''),
    }),
    ...(accepted !== undefined && { acceptedPackageIds: list(accepted) }),
  };
}

function list(value: string): string[] {
  return value
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry !== '');
}

/**
 * The arguments of `run`: at most one `--out <file>`, nothing else. Parsed before the run starts, so a malformed
 * command line never reaches the ledger.
 */
export function parseRunArgs(args: string[]): { out?: string } {
  let out: string | undefined;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] as string;
    if (arg !== '--out') throw new Error(`run: unexpected argument ${arg}`);
    if (out !== undefined) throw new Error('run: --out is given twice');
    const value = args[index + 1];
    if (value === undefined || value === '' || value.startsWith('--')) throw new Error('run: --out needs a file');
    out = value;
    index += 1;
  }
  return out === undefined ? {} : { out };
}

/**
 * Opens `out` for the report before the run, which mints items, so a path that cannot take the report (a directory, a
 * read-only file, a missing parent) fails first. The path is opened exactly as given, so the operating system resolves
 * it, symlinks included, and the report is later written through this same handle: what is checked is what is written.
 * The file is opened without truncation; the caller truncates it when it writes.
 */
export async function openOutput(out: string): Promise<FileHandle> {
  return open(out, 'a');
}
