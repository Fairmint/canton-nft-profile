// SPDX-License-Identifier: Apache-2.0

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { templateRef } from '../src/daml.ts';
import { JsonApiLedger, LedgerError, type ActiveContract } from '../src/ledger.ts';
import { Registry } from '../src/registry.ts';
import { handle } from '../src/server.ts';
import { ADMIN, ALICE, BOB, TRANSFERABLE, holding, instrumentIdText, mintOffer, rules } from './fixtures.ts';

/**
 * The parts of the Ledger JSON API v2 that `JsonApiLedger` uses, with the answers and error bodies of a Canton node. No
 * list is longer than `LIMIT`, the default of `http-list-max-elements-limit`.
 */
class FakeJsonApi {
  static readonly LIMIT = 200;
  contracts: ActiveContract[];
  /** The status the page endpoint answers when the node does not have it: 404 for Canton 3.4, 405 for 3.5. */
  missingPageRoute: 404 | 405 | undefined;
  offset = 42;
  readonly requests: { path: string; body: any; headers: Record<string, string> }[] = [];

  constructor(contracts: ActiveContract[]) {
    this.contracts = contracts;
  }

  ledger(): JsonApiLedger {
    return new JsonApiLedger({ url: 'http://ledger/', adminParty: ADMIN, token: 'secret', fetch: this.fetch });
  }

  requestsTo(path: string) {
    return this.requests.filter((request) => request.path === path);
  }

  readonly fetch = (async (input: string, init: RequestInit) => {
    init.signal?.throwIfAborted();
    const path = new URL(input).pathname;
    const body = init.body === undefined ? undefined : JSON.parse(String(init.body));
    this.requests.push({ path, body, headers: init.headers as Record<string, string> });
    if (path === '/v2/state/ledger-end') return Response.json({ offset: this.offset });
    if (path === '/v2/state/active-contracts') {
      if (body.verbose === true) return cantonError(400, 'INVALID_ARGUMENT'); // Not with an eventFormat.
      const entries = this.entries(body);
      return entries.length > FakeJsonApi.LIMIT
        ? cantonError(413, 'JSON_API_MAXIMUM_LIST_ELEMENTS_NUMBER_REACHED')
        : Response.json(entries);
    }
    if (path === '/v2/state/active-contracts-page' && this.missingPageRoute !== 404) {
      if (this.missingPageRoute === 405) return new Response('Method Not Allowed', { status: 405 });
      return this.page(body);
    }
    if (path === '/v2/events/events-by-contract-id') return this.events(body);
    return Response.json({ errors: [`HttpMethod(${init.method}), uri: ${input}`], status: 404 }, { status: 404 });
  }) as typeof fetch;

  private entries(body: any): unknown[] {
    const filter = body.eventFormat.filtersByParty[ADMIN].cumulative[0].identifierFilter.TemplateFilter.value;
    const entity = String(filter.templateId).split(':').pop();
    return this.contracts
      .filter((contract) => contract.templateId.endsWith(`:${entity}`))
      .map((contract) => ({
        workflowId: '',
        contractEntry: {
          JsActiveContract: {
            createdEvent: createdEvent(contract, filter.includeCreatedEventBlob),
            synchronizerId: contract.synchronizerId,
          },
        },
      }));
  }

  private page(body: any): Response {
    if (body.maxPageSize > FakeJsonApi.LIMIT) return cantonError(400, 'INVALID_ARGUMENT');
    const query = JSON.stringify([body.activeAtOffset, body.eventFormat]);
    const token = body.pageToken === undefined ? { query, start: 0 } : JSON.parse(atob(body.pageToken));
    if (token.query !== query) return cantonError(400, 'INVALID_ARGUMENT');
    const entries = this.entries(body);
    const end = token.start + body.maxPageSize;
    return Response.json({
      activeContracts: entries.slice(token.start, end),
      activeAtOffset: body.activeAtOffset,
      nextPageToken: end < entries.length ? btoa(JSON.stringify({ query, start: end })) : null,
    });
  }

  private events(body: any): Response {
    if (!/^[a-z0-9-]+$/.test(body.contractId)) return cantonError(400, 'INVALID_FIELD');
    const contract = this.contracts.find((candidate) => candidate.contractId === body.contractId);
    if (contract === undefined) return cantonError(404, 'CONTRACT_EVENTS_NOT_FOUND');
    return Response.json({
      created: { createdEvent: createdEvent(contract, true), synchronizerId: contract.synchronizerId },
      archived: null,
    });
  }
}

function cantonError(status: number, code: string): Response {
  return Response.json({ code, cause: 'a cause', errorCategory: 8 }, { status });
}

function createdEvent(contract: ActiveContract, blob: boolean) {
  return {
    contractId: contract.contractId,
    templateId: contract.templateId,
    packageName: contract.packageName,
    createArgument: contract.payload,
    createdEventBlob: blob ? contract.createdEventBlob : '',
    createdAt: contract.createdAt,
  };
}

const posters = (count: number) =>
  Array.from({ length: count }, (_, index) => holding(`h-${index}`, ALICE, 'posters', String(index), TRANSFERABLE));

async function quietly<T>(action: () => Promise<T>): Promise<T> {
  const original = console.error;
  console.error = () => undefined;
  try {
    return await action();
  } finally {
    console.error = original;
  }
}

describe('JsonApiLedger: active contracts', () => {
  it('reads every page as the admin, at one ledger offset, within the node limit', async () => {
    const api = new FakeJsonApi(posters(450));
    const contracts = await api.ledger().activeContracts(templateRef('NftHolding'));
    assert.deepEqual(contracts, api.contracts);
    const pages = api.requestsTo('/v2/state/active-contracts-page');
    assert.equal(pages.length, 3);
    assert.equal(api.requestsTo('/v2/state/ledger-end').length, 1);
    assert.equal(pages[0]?.headers.authorization, 'Bearer secret');
    assert.deepEqual(pages[0]?.body, {
      activeAtOffset: 42,
      eventFormat: {
        filtersByParty: {
          [ADMIN]: {
            cumulative: [
              {
                identifierFilter: {
                  TemplateFilter: {
                    value: {
                      templateId: '#NftProfileReference-v01:Nft.Profile.Reference:NftHolding',
                      includeCreatedEventBlob: true,
                    },
                  },
                },
              },
            ],
          },
        },
        verbose: true,
      },
      maxPageSize: 200,
    });
    assert.ok(pages[1]?.body.pageToken);
  });

  it('reads at a given offset, without blobs, when asked to', async () => {
    const api = new FakeJsonApi([rules('rules-1')]);
    const [contract] = await api.ledger().activeContracts(templateRef('NftRules'), { offset: 7, includeBlobs: false });
    assert.equal(contract?.contractId, 'rules-1');
    assert.equal(contract?.createdEventBlob, '');
    assert.equal(api.requestsTo('/v2/state/ledger-end').length, 0);
    assert.equal(api.requestsTo('/v2/state/active-contracts-page')[0]?.body.activeAtOffset, 7);
  });

  it('stops reading pages when the signal aborts', async () => {
    const stop = new AbortController();
    const api = new FakeJsonApi(posters(450));
    const ledger = new JsonApiLedger({
      url: 'http://ledger',
      adminParty: ADMIN,
      fetch: (async (input: string, init: RequestInit) => {
        const response = await api.fetch(input, init);
        if (input.endsWith('active-contracts-page')) stop.abort();
        return response;
      }) as typeof fetch,
    });
    await assert.rejects(ledger.activeContracts(templateRef('NftHolding'), { signal: stop.signal }), LedgerError);
    assert.equal(api.requestsTo('/v2/state/active-contracts-page').length, 1);
  });

  it('falls back to the unpaged endpoint on a node without the page endpoint, up to the node limit', async () => {
    for (const status of [404, 405] as const) {
      const api = new FakeJsonApi(posters(200));
      api.missingPageRoute = status;
      assert.equal((await api.ledger().activeContracts(templateRef('NftHolding'))).length, 200);
      assert.equal('verbose' in api.requestsTo('/v2/state/active-contracts')[0]?.body, false);
      api.contracts = posters(201);
      await assert.rejects(api.ledger().activeContracts(templateRef('NftHolding')), /HTTP 413/);
    }
  });

  it('does not fall back when the page endpoint itself answers an error', async () => {
    const paths: string[] = [];
    const ledger = new JsonApiLedger({
      url: 'http://ledger',
      adminParty: ADMIN,
      fetch: (async (url: string) => {
        paths.push(new URL(url).pathname);
        return url.endsWith('ledger-end')
          ? Response.json({ offset: 1 })
          : cantonError(404, 'NO_TEMPLATES_FOR_PACKAGE_NAME_AND_QUALIFIED_NAME');
      }) as typeof fetch,
    });
    await assert.rejects(ledger.activeContracts(templateRef('NftRules')), /NO_TEMPLATES_FOR_PACKAGE_NAME/);
    assert.deepEqual(paths, ['/v2/state/ledger-end', '/v2/state/active-contracts-page']);
  });

  it('serves a registry of more than 200 items: lookups, the listing and the allocation factory', async () => {
    const api = new FakeJsonApi([
      rules('rules-1'),
      ...posters(201),
      mintOffer('o', BOB, 'posters', 'new', TRANSFERABLE),
    ]);
    const registry = new Registry({ ledger: api.ledger(), adminParty: ADMIN, listedCollections: ['posters'] });
    const last = instrumentIdText('posters', '200');
    assert.equal((await registry.getInstrument(last)).id, last);
    const scans = api.requestsTo('/v2/state/active-contracts-page');
    assert.equal(new Set(scans.map((request) => request.body.activeAtOffset)).size, 1);
    assert.equal(api.requestsTo('/v2/state/ledger-end').length, 1);
    assert.ok(scans.every((request) => !JSON.stringify(request.body).includes('"includeCreatedEventBlob":true')));

    const ids: string[] = [];
    let pageToken: string | undefined;
    do {
      const page = await registry.listInstruments(100, pageToken);
      ids.push(...page.instruments.map((instrument) => instrument.id));
      pageToken = page.nextPageToken;
    } while (pageToken !== undefined);
    assert.equal(new Set(ids).size, 202);

    const factory = await registry.allocationFactory(
      {
        choiceArguments: {
          allocation: { admin: ADMIN, transferLegSides: [{ instrumentId: last }] },
          inputHoldingCids: ['h-200'],
        },
      },
      true
    );
    assert.equal(factory.choiceContext.disclosedContracts[0]?.createdEventBlob, 'blob-of-rules-1');
  });
});

describe('JsonApiLedger: one contract', () => {
  const event = createdEvent(rules('rules-1'), true);
  const answering = (reply: () => Response | Promise<Response>) =>
    new JsonApiLedger({ url: 'http://ledger', adminParty: ADMIN, fetch: (async () => reply()) as typeof fetch });

  it('returns an active contract; an unknown, malformed, empty or archived one is undefined', async () => {
    const ledger = new FakeJsonApi([rules('rules-1')]).ledger();
    assert.deepEqual(await ledger.contract('rules-1'), rules('rules-1'));
    for (const id of ['missing', 'not a contract id', '', 'a'.repeat(300)]) {
      assert.equal(await ledger.contract(id), undefined, id);
    }
    const archived = answering(() =>
      Response.json({ created: { createdEvent: event, synchronizerId: 'sync' }, archived: { archivedEvent: {} } })
    );
    assert.equal(await archived.contract('rules-1'), undefined);
  });

  it('throws on every other answer', async () => {
    const wrongPath = () => Response.json({ errors: ['no such route'], status: 404 }, { status: 404 });
    for (const reply of [
      wrongPath,
      () => new Response('<html>', { status: 404 }),
      () => cantonError(400, 'INVALID_ARGUMENT'), // a malformed admin party
      () => cantonError(403, 'PERMISSION_DENIED'),
      () => new Response('unavailable', { status: 503 }),
    ]) {
      await assert.rejects(answering(reply).contract('rules-1'), LedgerError);
    }
    // So a wrong ledger URL never tells a wallet that its offer is gone.
    const registry = new Registry({ ledger: answering(wrongPath), adminParty: ADMIN });
    const url = '/registry/transfer-instruction/v2/offer-1/choice-contexts/accept';
    assert.deepEqual(await quietly(() => handle(registry, { method: 'POST', url, body: {} })), {
      status: 500,
      body: { error: 'the registry cannot read the ledger' },
    });
  });

  it('reports a ledger that stalls while it sends its answer, or a missing token, as a ledger error', async () => {
    const stalled = answering(
      () =>
        new Response(
          new ReadableStream({
            pull(controller) {
              controller.error(new DOMException('The operation was aborted due to timeout', 'TimeoutError'));
            },
          })
        )
    );
    await assert.rejects(stalled.contract('rules-1'), (error: unknown) => {
      assert.ok(error instanceof LedgerError);
      assert.match(error.message, /timeout/);
      return true;
    });
    const withoutToken = new JsonApiLedger({
      url: 'http://ledger',
      adminParty: ADMIN,
      token: () => Promise.reject(new Error('no token file')),
    });
    await assert.rejects(withoutToken.ledgerEnd(), LedgerError);
  });

  it('ends a read whose token never arrives when the signal aborts or the timeout passes', async () => {
    const options = { url: 'http://ledger', adminParty: ADMIN, token: () => new Promise<never>(() => undefined) };
    const read = (ledger: JsonApiLedger, signal?: AbortSignal) =>
      ledger.activeContracts('#p:M:T', signal === undefined ? {} : { signal });
    // Keeps the test process alive: the timers of AbortSignal.timeout do not.
    const alive = setTimeout(() => undefined, 10_000);
    try {
      await assert.rejects(read(new JsonApiLedger(options), AbortSignal.timeout(10)), LedgerError);
      await assert.rejects(read(new JsonApiLedger(options), AbortSignal.abort()), LedgerError);
      await assert.rejects(read(new JsonApiLedger({ ...options, timeoutMs: 10 })), LedgerError);
    } finally {
      clearTimeout(alive);
    }
  });
});
