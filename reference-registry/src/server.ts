// SPDX-License-Identifier: Apache-2.0

import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';

import { LedgerError } from './ledger.ts';
import { Registry, RegistryError } from './registry.ts';

/** The response of one request: a status and a JSON body. */
export interface Reply {
  status: number;
  body: unknown;
  /** Headers besides `content-type`, by lower-case name. */
  headers?: Record<string, string>;
}

export interface Request {
  method: string;
  /** The raw request target, path and query, still percent-encoded. */
  url: string;
  body: unknown;
}

const MAX_BODY_BYTES = 1024 * 1024;
const DEFAULT_PAGE_SIZE = 25;
const MAX_PAGE_SIZE = 200;

/**
 * Routes one request. Paths and body shapes are those of the Splice token-standard OpenAPI documents
 * (`token-standard/splice-api-token-*` at the `spliceRef` pinned in `splice-dars.json`):
 *
 * - `token-metadata-v1`: `GET /registry/metadata/v1/info`, `/instruments`, `/instruments/{instrumentId}`
 * - `transfer-instruction-v1` and `-v2`: `POST /registry/transfer-instruction/{v1,v2}/transfer-factory`, `POST
 *   /registry/transfer-instruction/{v1,v2}/{transferInstructionId}/choice-contexts/{accept,reject,withdraw}`
 * - `allocation-instruction-v2`: `POST /registry/allocation-instruction/v2/allocation-factory`
 * - `allocation-v2`: `POST /registry/allocation/v2/settlement-factory`, `POST
 *   /registry/allocations/v2/{allocationId}/choice-contexts/{withdraw,cancel}`
 *
 * The reference package creates allocations at once (no allocation instruction) and has no V1 allocations, so the
 * allocation-instruction choice contexts and the V1 allocation paths are not served.
 *
 * Outside `/registry` it answers the health checks: `GET /healthz` when the process runs, `GET /readyz` when it can
 * read the registry's rules from the ledger.
 */
export async function handle(registry: Registry, request: Request): Promise<Reply> {
  try {
    return await route(registry, request);
  } catch (error) {
    if (error instanceof RegistryError) return { status: error.status, body: { error: error.message } };
    if (error instanceof LedgerError) {
      console.error(`ledger: ${error.message}`);
      return { status: 500, body: { error: 'the registry cannot read the ledger' } };
    }
    console.error(error);
    return { status: 500, body: { error: 'internal error' } };
  }
}

async function route(registry: Registry, request: Request): Promise<Reply> {
  const segments = pathSegments(request.url);
  const queryAt = request.url.indexOf('?');
  const parameters = new URLSearchParams(queryAt === -1 ? '' : request.url.slice(queryAt + 1));
  if (segments.length === 1 && segments[0] === 'healthz') {
    return onlyGet(request) ?? { status: 200, body: { status: 'ok' } };
  }
  if (segments.length === 1 && segments[0] === 'readyz') return onlyGet(request) ?? readiness(registry);
  if (segments[0] !== 'registry') return notFound();
  const rest = segments.slice(1);
  const at = (...expected: string[]): boolean =>
    rest.length === expected.length && expected.every((segment, index) => segment === '*' || segment === rest[index]);

  // token-metadata-v1
  if (at('metadata', 'v1', 'info')) {
    return onlyGet(request) ?? { status: 200, body: registry.info() };
  }
  if (at('metadata', 'v1', 'instruments')) {
    return (
      onlyGet(request) ?? {
        status: 200,
        body: await registry.listInstruments(
          pageSizeOf(parameters.get('pageSize')),
          parameters.get('pageToken') ?? undefined
        ),
      }
    );
  }
  const instrumentId = requestedInstrumentId(request.url);
  if (instrumentId !== undefined) {
    return onlyGet(request) ?? { status: 200, body: await registry.getInstrument(instrumentId) };
  }

  // transfer-instruction-v1 and -v2
  for (const version of ['v1', 'v2'] as const) {
    if (at('transfer-instruction', version, 'transfer-factory')) {
      return (
        onlyPost(request) ?? {
          status: 200,
          body: await registry.transferFactory(version, request.body, excludeDebug(request.body)),
        }
      );
    }
    for (const action of ['accept', 'reject', 'withdraw']) {
      if (at('transfer-instruction', version, '*', 'choice-contexts', action)) {
        return (
          onlyPost(request) ?? {
            status: 200,
            body: await registry.transferInstructionContext(decode(rest[2] as string), excludeDebug(request.body)),
          }
        );
      }
    }
  }

  // allocation-instruction-v2
  if (at('allocation-instruction', 'v2', 'allocation-factory')) {
    return (
      onlyPost(request) ?? {
        status: 200,
        body: await registry.allocationFactory(request.body, excludeDebug(request.body)),
      }
    );
  }

  // allocation-v2
  if (at('allocation', 'v2', 'settlement-factory')) {
    return (
      onlyPost(request) ?? {
        status: 200,
        body: await registry.settlementFactory(request.body, excludeDebug(request.body)),
      }
    );
  }
  for (const action of ['withdraw', 'cancel']) {
    if (at('allocations', 'v2', '*', 'choice-contexts', action)) {
      return (
        onlyPost(request) ?? {
          status: 200,
          body: await registry.allocationContext(decode(rest[2] as string), excludeDebug(request.body)),
        }
      );
    }
  }
  return notFound();
}

/** The path's segments, still percent-encoded: an instrument id contains '/', which a wallet encodes. */
function pathSegments(url: string): string[] {
  return (url.split('?')[0] ?? '').split('/').filter((segment) => segment !== '');
}

/**
 * The instrument id a `GET /registry/metadata/v1/instruments/{instrumentId}` names; `undefined` for any other path. It
 * reads the path exactly as `handle` does, so a wrapper of `handle` can check the caller against it.
 */
export function requestedInstrumentId(url: string): string | undefined {
  const segments = pathSegments(url);
  if (segments.length < 5 || segments.slice(0, 4).join('/') !== 'registry/metadata/v1/instruments') return undefined;
  // Accept the id percent-encoded as one segment or, from a client that did not encode it, as several.
  const id = segments.slice(4).join('/');
  try {
    return decodeURIComponent(id);
  } catch {
    return id;
  }
}

async function readiness(registry: Registry): Promise<Reply> {
  try {
    await registry.checkReady();
    return { status: 200, body: { status: 'ready' } };
  } catch (error) {
    const known = error instanceof RegistryError;
    if (!known) console.error(`not ready: ${error instanceof Error ? error.message : String(error)}`);
    const reason = known ? error.message : 'the registry cannot read the ledger';
    return { status: 503, body: { status: 'not ready', error: reason } };
  }
}

function notFound(): Reply {
  return { status: 404, body: { error: 'not found' } };
}

function onlyGet(request: Request): Reply | undefined {
  return request.method === 'GET' ? undefined : wrongMethod('GET');
}

function onlyPost(request: Request): Reply | undefined {
  return request.method === 'POST' ? undefined : wrongMethod('POST');
}

function wrongMethod(allow: string): Reply {
  return { status: 405, body: { error: 'method not allowed' }, headers: { allow } };
}

function decode(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    throw new RegistryError(400, 'path: malformed percent-encoding');
  }
}

/** A page larger than the maximum is cut to it: `nextPageToken` tells the client there is more. */
function pageSizeOf(value: string | null): number {
  if (value === null) return DEFAULT_PAGE_SIZE;
  const size = Number(value);
  if (!Number.isInteger(size) || size < 1) throw new RegistryError(400, 'pageSize: must be a positive integer');
  return Math.min(size, MAX_PAGE_SIZE);
}

function excludeDebug(body: unknown): boolean {
  return (
    typeof body === 'object' && body !== null && (body as { excludeDebugFields?: unknown }).excludeDebugFields === true
  );
}

export interface ServerOptions {
  /** `Access-Control-Allow-Origin` for browser wallets; omitted when unset. */
  corsOrigin?: string;
}

/** A Node HTTP server that answers the token-standard registry API. */
export function createRegistryServer(registry: Registry, options: ServerOptions = {}): Server {
  return createServer((req, res) => {
    // A request that fails outside `handle` (a client that disconnects mid-upload makes `readBody` reject with
    // ECONNRESET) must never become an unhandled rejection, which would end the process: close only this response.
    serve(registry, options, req, res).catch(() => {
      if (res.headersSent || req.destroyed) {
        res.destroy();
        return;
      }
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'request body: could not be read' }));
    });
  });
}

/**
 * Stops a server: it takes no new connections, finishes the requests in progress and, after the grace period, closes
 * the connections that are still open, such as a stalled upload. Called again while it stops, it resolves at once.
 */
export function shutdown(server: Server, graceMs = 10_000): Promise<void> {
  // `close` calls back only when the last connection ends, also on a later call.
  if (!server.listening) return Promise.resolve();
  return new Promise((resolve) => {
    server.close(() => resolve());
    setTimeout(() => server.closeAllConnections(), graceMs).unref();
  });
}

async function serve(
  registry: Registry,
  options: ServerOptions,
  req: IncomingMessage,
  res: ServerResponse
): Promise<void> {
  if (options.corsOrigin !== undefined) {
    res.setHeader('access-control-allow-origin', options.corsOrigin);
    res.setHeader('access-control-allow-methods', 'GET, POST, OPTIONS');
    res.setHeader('access-control-allow-headers', 'content-type, authorization');
    if (req.method === 'OPTIONS') {
      res.writeHead(204).end();
      return;
    }
  }
  let reply: Reply;
  const body = await readBody(req);
  if ('error' in body) {
    reply = { status: body.status, body: { error: body.error } };
  } else {
    reply = await handle(registry, { method: req.method ?? 'GET', url: req.url ?? '/', body: body.value });
  }
  res.writeHead(reply.status, { ...reply.headers, 'content-type': 'application/json' });
  res.end(JSON.stringify(reply.body));
}

async function readBody(req: IncomingMessage): Promise<{ value: unknown } | { status: number; error: string }> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = chunk as Buffer;
    size += buffer.length;
    if (size > MAX_BODY_BYTES) return { status: 413, error: 'request body too large' };
    chunks.push(buffer);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  if (text.trim() === '') return { value: undefined };
  try {
    return { value: JSON.parse(text) as unknown };
  } catch {
    return { status: 400, error: 'request body: is not JSON' };
  }
}
