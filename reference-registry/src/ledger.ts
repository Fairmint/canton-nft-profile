// SPDX-License-Identifier: Apache-2.0

import { readFile } from 'node:fs/promises';

/** An active contract as the registry reads it: enough to check it and to hand it out as a disclosed contract. */
export interface ActiveContract<T = unknown> {
  contractId: string;
  /** `<package id>:<module>:<entity>`, as the Ledger API reports it. */
  templateId: string;
  packageName: string;
  payload: T;
  createdEventBlob: string;
  synchronizerId: string;
  createdAt: string;
}

export interface ActiveContractsOptions {
  /** Read the active contracts at this ledger offset, from `ledgerEnd`; the current ledger end by default. */
  offset?: number;
  /** Whether to read created-event blobs, which only disclosure needs; default true. Without, they are empty. */
  includeBlobs?: boolean;
  /** Ends the whole read, all its pages, with a `LedgerError` when it aborts. */
  signal?: AbortSignal;
}

/**
 * What the registry needs from the ledger. Everything is read as the registry admin party, which signs every contract
 * of the reference package, so the admin sees all of them.
 */
export interface LedgerReader {
  /**
   * The current ledger end. The registry reads the templates of one answer at this one offset. Optional: without it
   * each read is of the ledger end at its own time.
   */
  ledgerEnd?(): Promise<number>;
  /** All the admin's active contracts of one template (a package-name reference such as `#pkg:Module:Entity`). */
  activeContracts(templateRef: string, options?: ActiveContractsOptions): Promise<ActiveContract[]>;
  /** One contract, if it is active and visible to the admin; `undefined` otherwise (unknown, archived or unseen). */
  contract(contractId: string): Promise<ActiveContract | undefined>;
}

export class LedgerError extends Error {
  /** The HTTP status, when the ledger answered. */
  readonly status: number | undefined;
  /** Canton's error code, such as `CONTRACT_EVENTS_NOT_FOUND`, when the answer's body names one. */
  readonly code: string | undefined;
  constructor(message: string, status?: number, code?: string) {
    super(message);
    this.name = 'LedgerError';
    this.status = status;
    this.code = code;
  }
}

export interface JsonApiLedgerOptions {
  /** Base URL of the participant's Ledger JSON API v2, e.g. `http://localhost:3975`. */
  url: string;
  /** The registry admin party: every read is made as this party. */
  adminParty: string;
  /** A bearer token, or a function that returns the current one (re-read on every request, so it can rotate). */
  token?: string | (() => Promise<string | undefined>);
  fetch?: typeof fetch;
  /** Per-request timeout; default 15 seconds. */
  timeoutMs?: number;
  /** Contracts per page of an active-contracts read; default 200. Keep it within the participant's page limit. */
  pageSize?: number;
}

/** A token read from a file on every request, so an external process can refresh it. */
export function tokenFromFile(path: string): () => Promise<string> {
  return async () => (await readFile(path, 'utf8')).trim();
}

/** The Ledger API accepts no longer contract id, so a longer one names no contract. */
const MAX_CONTRACT_ID_LENGTH = 255;

interface JsCreatedEvent {
  contractId: string;
  templateId: string;
  packageName: string;
  createArgument: unknown;
  createdEventBlob?: string;
  createdAt: string;
}

interface JsActiveContractsEntry {
  contractEntry?: { JsActiveContract?: { createdEvent: JsCreatedEvent; synchronizerId: string } };
}

/**
 * Reads the ledger through the Ledger JSON API v2: `GET /v2/state/ledger-end`, `POST /v2/state/active-contracts-page`
 * and `POST /v2/events/events-by-contract-id`.
 *
 * A participant without the `POST` page endpoint (Canton 3.5 and older) is read with `POST /v2/state/active-contracts`,
 * which answers `413` (it does not truncate) when a result exceeds the participant's `http-list-max-elements-limit`,
 * 200 by default. That bounds how many items the registry can serve from such a participant.
 */
export class JsonApiLedger implements LedgerReader {
  private readonly url: string;
  private readonly adminParty: string;
  private readonly token: JsonApiLedgerOptions['token'];
  private readonly fetchFn: typeof fetch;
  private readonly timeoutMs: number;
  private readonly pageSize: number;

  constructor(options: JsonApiLedgerOptions) {
    this.url = options.url.replace(/\/+$/, '');
    this.adminParty = options.adminParty;
    this.token = options.token;
    this.fetchFn = options.fetch ?? fetch;
    this.timeoutMs = options.timeoutMs ?? 15_000;
    this.pageSize = options.pageSize ?? 200;
  }

  async ledgerEnd(): Promise<number> {
    return this.readLedgerEnd();
  }

  private async readLedgerEnd(signal?: AbortSignal): Promise<number> {
    const end = (await this.request('GET', '/v2/state/ledger-end', undefined, signal)) as { offset?: number } | null;
    if (typeof end?.offset !== 'number') throw new LedgerError('ledger-end: no offset in the response');
    return end.offset;
  }

  async activeContracts(templateRef: string, options: ActiveContractsOptions = {}): Promise<ActiveContract[]> {
    const { includeBlobs = true, signal } = options;
    // One offset for every page: a page token is only valid at the offset and event format it was made with.
    const query = {
      activeAtOffset: options.offset ?? (await this.readLedgerEnd(signal)),
      eventFormat: this.eventFormat({
        TemplateFilter: { value: { templateId: templateRef, includeCreatedEventBlob: includeBlobs } },
      }),
    };
    const contracts: ActiveContract[] = [];
    for (const { contractEntry } of await this.activeContractEntries(query, signal)) {
      // Entries without an active contract are reassignments in flight.
      const active = contractEntry?.JsActiveContract;
      if (active != null) contracts.push(toActiveContract(active.createdEvent, active.synchronizerId, includeBlobs));
    }
    return contracts;
  }

  private async activeContractEntries(query: object, signal?: AbortSignal): Promise<JsActiveContractsEntry[]> {
    const entries: JsActiveContractsEntry[] = [];
    let pageToken: string | undefined;
    do {
      let page: { activeContracts?: JsActiveContractsEntry[]; nextPageToken?: string | null } | null;
      try {
        const body = { ...query, maxPageSize: this.pageSize, ...(pageToken !== undefined && { pageToken }) };
        page = (await this.request('POST', '/v2/state/active-contracts-page', body, signal)) as typeof page;
      } catch (error) {
        if (pageToken === undefined && isMissingRoute(error)) return this.unpagedActiveContractEntries(query, signal);
        throw error;
      }
      if (!Array.isArray(page?.activeContracts)) {
        throw new LedgerError('active-contracts-page: the response has no list of contracts');
      }
      for (const entry of page.activeContracts) entries.push(entry);
      pageToken = page.nextPageToken || undefined;
    } while (pageToken !== undefined);
    return entries;
  }

  private async unpagedActiveContractEntries(query: object, signal?: AbortSignal): Promise<JsActiveContractsEntry[]> {
    const entries = await this.request('POST', '/v2/state/active-contracts', query, signal);
    if (!Array.isArray(entries)) throw new LedgerError('active-contracts: the response is not a list');
    return entries as JsActiveContractsEntry[];
  }

  async contract(contractId: string): Promise<ActiveContract | undefined> {
    if (contractId === '' || contractId.length > MAX_CONTRACT_ID_LENGTH) return undefined;
    let response: {
      created?: { createdEvent: JsCreatedEvent; synchronizerId: string } | null;
      archived?: unknown;
    };
    try {
      response = (await this.request('POST', '/v2/events/events-by-contract-id', {
        contractId,
        eventFormat: this.eventFormat({ WildcardFilter: { value: { includeCreatedEventBlob: true } } }),
      })) as typeof response;
    } catch (error) {
      if (isUnknownContract(error)) return undefined;
      throw error;
    }
    if (response.created == null || response.archived != null) return undefined;
    // The synchronizer that sequenced the creation: the README's limits say what that means after a reassignment.
    return toActiveContract(response.created.createdEvent, response.created.synchronizerId, true);
  }

  private eventFormat(identifierFilter: unknown): unknown {
    return { filtersByParty: { [this.adminParty]: { cumulative: [{ identifierFilter }] } }, verbose: true };
  }

  private async request(method: 'GET' | 'POST', path: string, body?: unknown, signal?: AbortSignal): Promise<unknown> {
    const headers: Record<string, string> = { accept: 'application/json' };
    if (body !== undefined) headers['content-type'] = 'application/json';
    const deadline = AbortSignal.any([AbortSignal.timeout(this.timeoutMs), ...(signal === undefined ? [] : [signal])]);
    let response: Response;
    let text: string;
    try {
      const token = typeof this.token === 'function' ? await before(deadline, this.token()) : this.token;
      if (token !== undefined && token !== '') headers.authorization = `Bearer ${token}`;
      response = await this.fetchFn(`${this.url}${path}`, {
        method,
        headers,
        ...(body !== undefined && { body: JSON.stringify(body) }),
        signal: deadline,
      });
      text = await response.text();
    } catch (error) {
      throw new LedgerError(`${method} ${path}: ${describe(error)}`);
    }
    if (!response.ok) {
      const message = `${method} ${path}: HTTP ${response.status} ${text.slice(0, 500)}`;
      throw new LedgerError(message, response.status, cantonErrorCode(text));
    }
    try {
      return JSON.parse(text) as unknown;
    } catch {
      throw new LedgerError(`${method} ${path}: the response is not JSON`);
    }
  }
}

/** The promise's value, or the signal's reason if it aborts first: a token function takes no signal of its own. */
async function before<T>(signal: AbortSignal, promise: Promise<T>): Promise<T> {
  let abort = () => {};
  const aborted = new Promise<never>((_, reject) => {
    abort = () => reject(signal.reason);
    if (signal.aborted) abort();
    else signal.addEventListener('abort', abort, { once: true });
  });
  try {
    return await Promise.race([promise, aborted]);
  } finally {
    signal.removeEventListener('abort', abort);
  }
}

/**
 * `fetch` reports every connection failure as `fetch failed` and gives the reason, such as `ECONNREFUSED`, as the
 * cause.
 */
function describe(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  // A cast, because `Error.cause` is ES2022 and code that copies this file may compile with the ES2020 library.
  const { cause } = error as { cause?: unknown };
  if (!(cause instanceof Error)) return error.message;
  return `${error.message} (${cause.message || String((cause as { code?: unknown }).code)})`;
}

/** The `code` of a Canton error body; `undefined` for any other body, such as a proxy's or that of a wrong path. */
function cantonErrorCode(text: string): string | undefined {
  try {
    const code = (JSON.parse(text) as { code?: unknown } | null)?.code;
    return typeof code === 'string' ? code : undefined;
  } catch {
    return undefined;
  }
}

/** The participant has no such route: Canton 3.4 answers 404, and 3.5, which has only a `GET` page endpoint, 405. */
function isMissingRoute(error: unknown): boolean {
  return error instanceof LedgerError && (error.status === 404 || error.status === 405) && error.code === undefined;
}

/**
 * The ledger's own answer that a contract id is unknown, not visible to the admin (`CONTRACT_EVENTS_NOT_FOUND`) or
 * malformed (`INVALID_FIELD`). Any other 400 or 404, such as that of a wrong ledger URL, is an error.
 */
function isUnknownContract(error: unknown): boolean {
  return (
    error instanceof LedgerError &&
    ((error.status === 404 && error.code === 'CONTRACT_EVENTS_NOT_FOUND') ||
      (error.status === 400 && error.code === 'INVALID_FIELD'))
  );
}

function toActiveContract(event: JsCreatedEvent, synchronizerId: string, blobRequired: boolean): ActiveContract {
  if (blobRequired && !event.createdEventBlob) {
    throw new LedgerError(`contract ${event.contractId}: the ledger returned no created-event blob`);
  }
  return {
    contractId: event.contractId,
    templateId: event.templateId,
    packageName: event.packageName,
    payload: event.createArgument,
    createdEventBlob: event.createdEventBlob ?? '',
    synchronizerId,
    createdAt: event.createdAt,
  };
}
