// SPDX-License-Identifier: Apache-2.0

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { connect, type AddressInfo } from 'node:net';
import { after, before, describe, it } from 'node:test';

import { loadConfig } from '../src/config.ts';
import { RULES_CONTEXT_KEY } from '../src/daml.ts';
import { INSTRUMENT_NOT_FOUND, Registry } from '../src/registry.ts';
import { createRegistryServer, handle, requestedInstrumentId, shutdown, type Request } from '../src/server.ts';
import {
  ADMIN,
  ALICE,
  BOB,
  FakeLedger,
  SOULBOUND,
  TRANSFERABLE,
  holding,
  instrumentIdText,
  mintOffer,
  rules,
} from './fixtures.ts';

const CERTIFICATE = instrumentIdText('certificates', '0b6f6c1e-5b0e-4d55-9a53-2f1f0b7c9e21');

function testRegistry(): Registry {
  return new Registry({
    ledger: new FakeLedger([
      rules('rules-1'),
      holding('h-poster', ALICE, 'posters', '1', TRANSFERABLE),
      holding('h-cert', ALICE, 'certificates', '0b6f6c1e-5b0e-4d55-9a53-2f1f0b7c9e21', SOULBOUND),
      mintOffer('offer-1', BOB, 'certificates', 'c2', SOULBOUND),
    ]),
    adminParty: ADMIN,
    listedCollections: ['posters'],
  });
}

const get = (url: string) => handle(testRegistry(), { method: 'GET', url, body: undefined });
const post = (url: string, body: unknown = {}) => handle(testRegistry(), { method: 'POST', url, body });

describe('routes', () => {
  it('serves the metadata API', async () => {
    const info = await get('/registry/metadata/v1/info');
    assert.equal(info.status, 200);
    assert.equal((info.body as { adminId: string }).adminId, ADMIN);

    const list = await get('/registry/metadata/v1/instruments?pageSize=10');
    assert.equal(list.status, 200);
    assert.deepEqual(
      (list.body as { instruments: { id: string }[] }).instruments.map((instrument) => instrument.id),
      [instrumentIdText('posters', '1')]
    );
  });

  it('looks up an instrument by its percent-encoded id, or by an id a client left unencoded', async () => {
    const encoded = await get(`/registry/metadata/v1/instruments/${encodeURIComponent(CERTIFICATE)}`);
    assert.equal(encoded.status, 200);
    assert.equal((encoded.body as { id: string }).id, CERTIFICATE);
    const raw = await get(`/registry/metadata/v1/instruments/${CERTIFICATE}`);
    assert.equal(raw.status, 200);
  });

  it('answers the same 404 body for an unknown and a malformed instrument id', async () => {
    const unknown = await get(
      `/registry/metadata/v1/instruments/${encodeURIComponent(instrumentIdText('certificates', 'nope'))}`
    );
    const malformed = await get('/registry/metadata/v1/instruments/whatever');
    assert.deepEqual(unknown, { status: 404, body: { error: INSTRUMENT_NOT_FOUND } });
    assert.deepEqual(malformed, unknown);
  });

  it('serves the V1 and V2 transfer-instruction choice contexts', async () => {
    for (const version of ['v1', 'v2']) {
      for (const action of ['accept', 'reject', 'withdraw']) {
        const reply = await post(`/registry/transfer-instruction/${version}/offer-1/choice-contexts/${action}`, {
          excludeDebugFields: true,
        });
        assert.equal(reply.status, 200, `${version} ${action}`);
        const body = reply.body as { choiceContextData: { values: Record<string, { value: string }> } };
        assert.equal(body.choiceContextData.values[RULES_CONTEXT_KEY]?.value, 'rules-1');
      }
    }
    const missing = await post('/registry/transfer-instruction/v2/nope/choice-contexts/accept');
    assert.equal(missing.status, 404);
  });

  it('serves the allocation paths of the V2 APIs only', async () => {
    assert.equal((await post('/registry/allocations/v2/nope/choice-contexts/withdraw')).status, 404);
    assert.equal((await post('/registry/allocations/v2/nope/choice-contexts/cancel')).status, 404);
    assert.deepEqual(await post('/registry/allocations/v1/nope/choice-contexts/execute-transfer'), {
      status: 404,
      body: { error: 'not found' },
    });
    const factory = await post('/registry/allocation-instruction/v2/allocation-factory', {
      choiceArguments: {
        allocation: { admin: ADMIN, transferLegSides: [{ instrumentId: instrumentIdText('posters', '1') }] },
        inputHoldingCids: [],
      },
    });
    assert.equal(factory.status, 200);
    assert.equal((factory.body as { factoryId: string }).factoryId, 'rules-1');
    // A caller who knows only the admin party gets nothing, in particular not the rules contract.
    const anonymous = await post('/registry/allocation-instruction/v2/allocation-factory', {
      choiceArguments: { allocation: { admin: ADMIN }, inputHoldingCids: [] },
    });
    assert.equal(anonymous.status, 400);
    assert.equal(JSON.stringify(anonymous.body).includes('rules-1'), false);
  });

  it('answers 400 for a bad request, 405 for a wrong method and 404 for an unknown path', async () => {
    assert.equal((await post('/registry/transfer-instruction/v2/transfer-factory', {})).status, 400);
    assert.equal((await get('/registry/metadata/v1/instruments?pageSize=0')).status, 400);
    assert.equal((await post('/registry/metadata/v1/info')).status, 405);
    assert.equal((await get('/registry/transfer-instruction/v2/offer-1/choice-contexts/accept')).status, 405);
    assert.equal((await get('/registry/metadata/v2/info')).status, 404);
    assert.equal((await get('/elsewhere')).status, 404);
  });

  it('lets a wrapper refuse a lookup exactly as an unknown id is refused', async () => {
    const guarded = async (request: Request) => {
      const id = requestedInstrumentId(request.url);
      return id === CERTIFICATE
        ? { status: 404, body: { error: INSTRUMENT_NOT_FOUND } }
        : handle(testRegistry(), request);
    };
    const unknown = await get(`/registry/metadata/v1/instruments/${encodeURIComponent('cip-133/id:nft/c/unknown')}`);
    for (const url of [
      `/registry/metadata/v1/instruments/${encodeURIComponent(CERTIFICATE)}`,
      `/registry/metadata/v1/instruments/${CERTIFICATE}`,
      `//registry//metadata/v1/instruments//${CERTIFICATE}/?a=b`,
    ]) {
      assert.equal((await get(url)).status, 200, url);
      assert.deepEqual(await guarded({ method: 'GET', url, body: undefined }), unknown, url);
    }
    assert.equal(requestedInstrumentId('/registry/metadata/v1/instruments?pageToken=a/b'), undefined);
    assert.equal(requestedInstrumentId('/registry/metadata/v1/instruments/%zz'), '%zz');
  });

  it('names the allowed method in a 405', async () => {
    assert.deepEqual((await post('/registry/metadata/v1/info')).headers, { allow: 'GET' });
    assert.deepEqual((await get('/registry/transfer-instruction/v2/transfer-factory')).headers, { allow: 'POST' });
  });

  it('answers 404 for a path of slashes only', async () => {
    for (const url of ['//', '/', '///?pageSize=1', '']) assert.equal((await get(url)).status, 404, url);
  });

  it('cuts a page size over the maximum to 200 and says there is more', async () => {
    const ledger = new FakeLedger(
      Array.from({ length: 201 }, (_, index) => holding(`h-${index}`, ALICE, 'posters', String(index), TRANSFERABLE))
    );
    const registry = new Registry({ ledger, adminParty: ADMIN, listedCollections: ['posters'] });
    const list = async (query: string) => {
      const url = `/registry/metadata/v1/instruments?${query}`;
      const reply = await handle(registry, { method: 'GET', url, body: undefined });
      assert.equal(reply.status, 200);
      return reply.body as { instruments: { id: string }[]; nextPageToken?: string };
    };
    const first = await list('pageSize=500');
    assert.equal(first.instruments.length, 200);
    assert.ok(first.nextPageToken !== undefined);
    const second = await list(`pageSize=500&pageToken=${encodeURIComponent(first.nextPageToken)}`);
    assert.equal(second.instruments.length, 1);
    assert.equal(second.nextPageToken, undefined);
    assert.equal((await get('/registry/metadata/v1/instruments?pageSize=1.5')).status, 400);
  });

  it('reports health without the ledger, and readiness with it', async () => {
    const original = console.error;
    console.error = () => undefined;
    try {
      const failing = new Registry({
        adminParty: ADMIN,
        ledger: {
          activeContracts: () => Promise.reject(new Error('secret detail')),
          contract: () => Promise.reject(new Error('secret detail')),
        },
      });
      const probe = (registry: Registry, url: string) => handle(registry, { method: 'GET', url, body: undefined });
      assert.deepEqual(await probe(failing, '/healthz'), { status: 200, body: { status: 'ok' } });
      assert.deepEqual(await probe(failing, '/readyz'), {
        status: 503,
        body: { status: 'not ready', error: 'the registry cannot read the ledger' },
      });
      // The wrong admin party reads an empty ledger.
      assert.deepEqual(await probe(new Registry({ adminParty: 'nobody', ledger: new FakeLedger([]) }), '/readyz'), {
        status: 503,
        body: { status: 'not ready', error: 'the registry has no NftRules contract' },
      });
      assert.deepEqual(await get('/readyz'), { status: 200, body: { status: 'ready' } });
      assert.equal((await post('/readyz')).status, 405);
    } finally {
      console.error = original;
    }
  });

  it('hides ledger errors behind a 500', async () => {
    const failing = new Registry({
      adminParty: ADMIN,
      ledger: {
        activeContracts: () => Promise.reject(new Error('boom')),
        contract: () => Promise.reject(new Error('boom')),
      },
    });
    const original = console.error;
    console.error = () => undefined;
    try {
      const reply = await handle(failing, { method: 'GET', url: '/registry/metadata/v1/instruments', body: undefined });
      assert.deepEqual(reply, { status: 500, body: { error: 'internal error' } });
    } finally {
      console.error = original;
    }
  });
});

describe('HTTP server', () => {
  const server = createRegistryServer(testRegistry(), { corsOrigin: '*' });
  let base = '';
  before(async () => {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  after(() => new Promise<void>((resolve) => server.close(() => resolve())));

  it('answers JSON with CORS headers', async () => {
    const response = await fetch(`${base}/registry/metadata/v1/info`);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'application/json');
    assert.equal(response.headers.get('access-control-allow-origin'), '*');
    assert.equal(((await response.json()) as { adminId: string }).adminId, ADMIN);
  });

  it('reads a JSON body and refuses one that is not JSON', async () => {
    const ok = await fetch(`${base}/registry/transfer-instruction/v1/offer-1/choice-contexts/accept`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ excludeDebugFields: true }),
    });
    assert.equal(ok.status, 200);
    const bad = await fetch(`${base}/registry/transfer-instruction/v1/offer-1/choice-contexts/accept`, {
      method: 'POST',
      body: '{',
    });
    assert.equal(bad.status, 400);
    const preflight = await fetch(`${base}/registry/metadata/v1/info`, { method: 'OPTIONS' });
    assert.equal(preflight.status, 204);
  });

  it('survives a client that disconnects during an upload: no unhandled rejection, and it keeps serving', async () => {
    const rejections: unknown[] = [];
    const record = (reason: unknown): void => {
      rejections.push(reason);
    };
    process.on('unhandledRejection', record);
    try {
      const { port } = server.address() as AddressInfo;
      await new Promise<void>((resolve, reject) => {
        const socket = connect(port, '127.0.0.1', () => {
          socket.write(
            'POST /registry/transfer-instruction/v1/offer-1/choice-contexts/accept HTTP/1.1\r\n' +
              'Host: 127.0.0.1\r\ncontent-type: application/json\r\ncontent-length: 1000\r\n\r\n{"excl'
          );
          setTimeout(() => {
            socket.destroy();
            resolve();
          }, 50);
        });
        socket.on('error', reject);
      });
      await new Promise((resolve) => setTimeout(resolve, 100));
      assert.deepEqual(rejections, []);
      const after = await fetch(`${base}/registry/metadata/v1/info`);
      assert.equal(after.status, 200);
    } finally {
      process.off('unhandledRejection', record);
    }
  });
});

describe('shutdown', () => {
  it('closes a stalled upload after the grace period', async () => {
    const server = createRegistryServer(testRegistry());
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    const closed = new Promise<void>((resolve) => {
      const socket = connect(port, '127.0.0.1', () => {
        socket.write('POST /registry/metadata/v1/info HTTP/1.1\r\nHost: x\r\ncontent-length: 1000\r\n\r\n{');
      });
      socket.on('error', () => undefined);
      socket.on('close', () => resolve());
    });
    await new Promise((resolve) => server.once('request', resolve));
    const started = Date.now();
    await shutdown(server, 200);
    await closed;
    assert.ok(Date.now() - started >= 150, 'the open request had its grace period');
    assert.ok(Date.now() - started < 5_000);
  });

  it('resolves a second shutdown at once while a connection is stalled', { timeout: 10_000 }, async () => {
    const stalled = createServer(() => {});
    stalled.listen(0, '127.0.0.1');
    await once(stalled, 'listening');
    const { port } = stalled.address() as AddressInfo;
    const request = fetch(`http://127.0.0.1:${port}/`).catch(() => undefined);
    await once(stalled, 'request');
    let stopped = false;
    const first = shutdown(stalled, 60_000).then(() => (stopped = true));
    await shutdown(stalled, 60_000);
    assert.equal(stopped, false);
    stalled.closeAllConnections();
    await Promise.all([first, request]);
  });

  it('stops the server when npm start gets SIGTERM', { timeout: 30_000 }, async () => {
    const npm = spawn('npm', ['start'], {
      cwd: new URL('..', import.meta.url),
      env: { ...process.env, LEDGER_API_URL: 'http://127.0.0.1:1', REGISTRY_ADMIN_PARTY: ADMIN, PORT: '0' },
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    for await (const chunk of npm.stdout.iterator({ destroyOnReturn: false })) {
      if (String(chunk).includes('listed collections')) break;
    }
    npm.stdout.resume();
    npm.kill('SIGTERM');
    // The server holds the other end of npm's output, so it ends only with the server.
    await once(npm.stdout, 'end');
  });
});

describe('config', () => {
  it('reads the environment', () => {
    const config = loadConfig({
      LEDGER_API_URL: 'http://localhost:3975',
      REGISTRY_ADMIN_PARTY: ADMIN,
      LISTED_COLLECTIONS: 'posters, prints',
      REGISTRY_OPERATORS: 'op-a,op-b',
    });
    assert.deepEqual(config, {
      port: 8080,
      host: '127.0.0.1',
      ledgerUrl: 'http://localhost:3975',
      adminParty: ADMIN,
      listedCollections: ['posters', 'prints'],
      withheldCollections: [],
      operators: ['op-a', 'op-b'],
    });
    assert.throws(() => loadConfig({ REGISTRY_ADMIN_PARTY: ADMIN }), /LEDGER_API_URL/);
    assert.throws(
      () =>
        loadConfig({
          LEDGER_API_URL: 'x',
          REGISTRY_ADMIN_PARTY: ADMIN,
          LEDGER_API_TOKEN: 'a',
          LEDGER_API_TOKEN_FILE: 'b',
        }),
      /not both/
    );
  });

  it('reads collection ids with commas or outer spaces from a JSON list', () => {
    const load = (value: string) =>
      loadConfig({
        LEDGER_API_URL: 'http://localhost:3975',
        REGISTRY_ADMIN_PARTY: ADMIN,
        LISTED_COLLECTIONS: value,
        WITHHELD_COLLECTIONS: value,
      });
    const config = load(' ["Acme, Inc", " outer "] ');
    assert.deepEqual(config.listedCollections, ['Acme, Inc', ' outer ']);
    assert.deepEqual(config.withheldCollections, ['Acme, Inc', ' outer ']);
    for (const value of ['[posters]', '["posters", 1]', '["posters", ""]', '["posters"']) {
      assert.throws(() => load(value), /LISTED_COLLECTIONS starts with \[, so it must be a JSON list|WITHHELD/, value);
    }
  });

  it('reads the names of a renamed copy of the reference package', () => {
    const config = loadConfig({
      LEDGER_API_URL: 'https://ledger.example/api',
      REGISTRY_ADMIN_PARTY: ADMIN,
      REGISTRY_PACKAGE_NAME: 'AcmeArtNft',
      REGISTRY_MODULE_NAME: 'Acme.Art',
    });
    assert.equal(config.packageName, 'AcmeArtNft');
    assert.equal(config.moduleName, 'Acme.Art');
  });

  it('refuses a ledger URL without a scheme, and * as a withheld collection', () => {
    for (const url of ['localhost:3975', 'ledger', 'ftp://ledger']) {
      assert.throws(() => loadConfig({ LEDGER_API_URL: url, REGISTRY_ADMIN_PARTY: ADMIN }), /http:\/\/ or https:\/\//);
    }
    assert.throws(
      () =>
        loadConfig({
          LEDGER_API_URL: 'http://localhost:3975',
          REGISTRY_ADMIN_PARTY: ADMIN,
          WITHHELD_COLLECTIONS: '*',
        }),
      /WITHHELD_COLLECTIONS/
    );
  });
});
