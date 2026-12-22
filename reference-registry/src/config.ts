// SPDX-License-Identifier: Apache-2.0

export interface Config {
  port: number;
  host: string;
  ledgerUrl: string;
  adminParty: string;
  token?: string;
  tokenFile?: string;
  listedCollections: string[];
  withheldCollections: string[];
  operators?: string[];
  packageName?: string;
  moduleName?: string;
  corsOrigin?: string;
}

/** Reads the configuration from environment variables; see the README for each one. */
export function loadConfig(env: Record<string, string | undefined>): Config {
  const required = (name: string): string => {
    const value = env[name];
    if (value === undefined || value.trim() === '') throw new Error(`${name} must be set`);
    return value.trim();
  };
  const optional = (name: string): string | undefined => {
    const value = env[name]?.trim();
    return value === undefined || value === '' ? undefined : value;
  };
  const list = (name: string): string[] =>
    (optional(name) ?? '')
      .split(',')
      .map((entry) => entry.trim())
      .filter((entry) => entry !== '');

  /**
   * Collection ids: comma-separated, or a JSON list when the value starts with `[`. A collection id may contain a comma
   * or start or end with a space, which only the JSON list can express.
   */
  const collectionIds = (name: string): string[] => {
    const value = optional(name);
    if (value === undefined || !value.startsWith('[')) return list(name);
    let ids: unknown;
    try {
      ids = JSON.parse(value);
    } catch {
      ids = undefined;
    }
    if (!Array.isArray(ids) || !ids.every((id): id is string => typeof id === 'string' && id !== '')) {
      throw new Error(`${name} starts with [, so it must be a JSON list of collection ids`);
    }
    return ids;
  };

  const port = Number(optional('PORT') ?? '8080');
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('PORT must be a port number');
  const token = optional('LEDGER_API_TOKEN');
  const tokenFile = optional('LEDGER_API_TOKEN_FILE');
  if (token !== undefined && tokenFile !== undefined) {
    throw new Error('set LEDGER_API_TOKEN or LEDGER_API_TOKEN_FILE, not both');
  }
  const operators = optional('REGISTRY_OPERATORS') === undefined ? undefined : list('REGISTRY_OPERATORS');
  const packageName = optional('REGISTRY_PACKAGE_NAME');
  const moduleName = optional('REGISTRY_MODULE_NAME');
  const corsOrigin = optional('CORS_ORIGIN');
  const ledgerUrl = required('LEDGER_API_URL');
  // Without a scheme, `localhost:3975` parses as a URL whose scheme is `localhost:`.
  if (!URL.canParse(ledgerUrl) || !['http:', 'https:'].includes(new URL(ledgerUrl).protocol)) {
    throw new Error('LEDGER_API_URL must be an http:// or https:// URL');
  }
  const withheldCollections = collectionIds('WITHHELD_COLLECTIONS');
  if (withheldCollections.includes('*')) {
    throw new Error('WITHHELD_COLLECTIONS must name collections; only LISTED_COLLECTIONS accepts *');
  }
  return {
    port,
    host: optional('HOST') ?? '127.0.0.1',
    ledgerUrl,
    adminParty: required('REGISTRY_ADMIN_PARTY'),
    ...(token !== undefined && { token }),
    ...(tokenFile !== undefined && { tokenFile }),
    listedCollections: collectionIds('LISTED_COLLECTIONS'),
    withheldCollections,
    ...(operators !== undefined && { operators }),
    ...(packageName !== undefined && { packageName }),
    ...(moduleName !== undefined && { moduleName }),
    ...(corsOrigin !== undefined && { corsOrigin }),
  };
}
