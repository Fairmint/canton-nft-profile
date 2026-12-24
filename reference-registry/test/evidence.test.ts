// SPDX-License-Identifier: Apache-2.0

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';

import {
  NFT_INTERFACE_PACKAGE_ID,
  NFT_INTERFACE_PACKAGE_NAME,
  NFT_INTERFACE_VERSION,
  NFT_NAME_KEY,
  REFERENCE_PACKAGE_MIN_VERSION,
  REFERENCE_PACKAGE_NAME,
  SOULBOUND_TRANSFER_REFUSAL,
  TRANSFER_INSTRUCTION_V2_PACKAGE_ID,
  TRANSFER_INSTRUCTION_V2_PACKAGE_NAME,
  TRANSFER_INSTRUCTION_V2_VERSION,
  type HoldingView,
  type Party,
} from '../src/daml.ts';
import { authFromEnv, loadEvidenceCliConfig, openOutput, parseRunArgs } from '../src/evidence/config.ts';
import { inProcessRegistry } from '../src/evidence/in-process.ts';
import { LedgerApiError, staticAuth } from '../src/evidence/ledger-client.ts';
import { PackageResolutionError, compareVersions, packageProblems } from '../src/evidence/packages.ts';
import {
  collectionIdProblems,
  parseNftInstrumentIdText,
  publicFetchProblems,
  type PublicFetchResult,
} from '../src/evidence/public-fetch.ts';
import {
  EVIDENCE_FORMAT,
  EVIDENCE_PLAN_FORMAT,
  EvidenceError,
  REVIEWER_PACK_FORMAT,
  planEvidence,
  refusalOf,
  runEvidence,
  type EvidenceParties,
} from '../src/evidence/runner.ts';
import {
  VERIFICATION_REPORT_FORMAT,
  formatVerificationReport,
  parseReviewerPack,
  verifierRequirements,
  submissionOutcomeOf,
  verifyReviewerPack,
} from '../src/evidence/verify.ts';
import { Registry } from '../src/registry.ts';
import { ADMIN, ALICE, BOB, OPERATOR, PACKAGE_ID, basic, instrumentIdText, preapproval } from './fixtures.ts';
import { OTHER_SYNCHRONIZER_ID, SYNCHRONIZER_ID, SimulatedLedger } from './simulated-ledger.ts';

const VERIFIER = 'verifier::fixture';
const PARTIES: EvidenceParties = { admin: ADMIN, operator: OPERATOR, holderA: ALICE, holderB: BOB };

function fetchResult(overrides: { holding?: Partial<HoldingView>; signatories?: string[] } = {}): PublicFetchResult {
  return {
    holdingView: {
      account: basic(ALICE),
      instrumentId: { admin: ADMIN, id: instrumentIdText('posters', '7') },
      amount: '1.0000000000',
      lock: null,
      meta: { values: { [NFT_NAME_KEY]: 'Poster 7' } },
      ...overrides.holding,
    },
    nftView: { mode: 'NftMode_Transferable', uniqueness: 'NftUniqueness_Policy', revocable: null, supersedes: null },
    signatories: overrides.signatories ?? [ADMIN, OPERATOR],
  };
}

describe('publicFetchProblems (the Daml function, in TypeScript)', () => {
  it('passes an item the registry and its operator signed', () => {
    assert.deepEqual(publicFetchProblems(ADMIN, [OPERATOR], fetchResult()), []);
  });

  it('names a registry that is not the expected one, and each missing signatory', () => {
    assert.deepEqual(publicFetchProblems(BOB, [OPERATOR], fetchResult({ signatories: [OPERATOR] })), [
      'instrumentId.admin: is not the expected registry',
      `signatories: '${BOB}' did not sign the holding`,
    ]);
    assert.deepEqual(publicFetchProblems(ADMIN, [OPERATOR, ADMIN], fetchResult({ signatories: [ADMIN] })), [
      `signatories: '${OPERATOR}' did not sign the holding`,
    ]);
  });

  it('requires the signature of the owner of an item declared not revocable', () => {
    const declared = (signatories: string[]) => {
      const result = fetchResult({ signatories });
      return { ...result, nftView: { ...result.nftView, revocable: false } };
    };
    const owner = fetchResult().holdingView.account.owner as string;
    assert.deepEqual(publicFetchProblems(ADMIN, [OPERATOR], declared([ADMIN, OPERATOR])), [
      'signatories: the owner did not sign an item declared not revocable',
    ]);
    assert.deepEqual(publicFetchProblems(ADMIN, [OPERATOR], declared([ADMIN, OPERATOR, owner])), []);
  });

  it('checks the holding as nftHoldingProblems does', () => {
    const problems = publicFetchProblems(
      ADMIN,
      [],
      fetchResult({
        holding: {
          amount: '2.0',
          account: { owner: null, provider: null, id: '' },
          instrumentId: { admin: ADMIN, id: 'cip-133/id:nft/posters' },
          meta: {
            values: {
              'cip-133/nft-image': '',
              'cip-133/nft-colour': 'red',
              'cip-133/nft-content-hash': 'sha256:abc',
              'cip-133/nft-expires-at': '2027-02-29T00:00:00Z',
              'cip-133/nft-royalty-bps': '10001',
              'cip-133/nft-content-final': 'false',
              'cip-133/nft-mode': 'soulbound',
              'example.com/other': 'kept',
            },
          },
        },
      })
    );
    assert.deepEqual(problems, [
      'amount: must be 1.0',
      'account.owner: must be set',
      'instrumentId.id: must have the form cip-133/id:nft/<collectionId>/<tokenId>',
      `meta: ${NFT_NAME_KEY} is required`,
      'meta: cip-133/nft-image must be non-empty',
      'meta: cip-133/nft-content-hash must be <algorithm>:<hex>, such as sha256:<64 hex digits>',
      'meta: cip-133/nft-expires-at must be a UTC time, such as 2027-01-31T23:59:59Z',
      'meta: cip-133/nft-royalty-bps and cip-133/nft-royalty-recipient must be set together',
      'meta: cip-133/nft-royalty-bps must be a whole number from 1 to 10000',
      'meta: cip-133/nft-content-final must be true, or left out',
      'meta: cip-133/nft-mode describes an offer and is not set on an item',
    ]);
  });

  it('accepts the collection, expiry, royalty and final keys', () => {
    const result = fetchResult({
      holding: {
        instrumentId: { admin: ADMIN, id: instrumentIdText('posters', '1') },
        meta: {
          values: {
            [NFT_NAME_KEY]: 'x',
            'cip-133/nft-collection-name': 'Posters',
            'cip-133/nft-collection-uri': 'https://example.com/posters.json',
            'cip-133/nft-expires-at': '2028-02-29T00:00:00Z',
            'cip-133/nft-royalty-bps': '250',
            'cip-133/nft-royalty-recipient': OPERATOR,
            'cip-133/nft-content-final': 'true',
          },
        },
      },
    });
    assert.deepEqual(publicFetchProblems(ADMIN, [OPERATOR], result), []);
  });

  it('accepts a well-formed content hash and a token id that contains a slash', () => {
    const result = fetchResult({
      holding: {
        instrumentId: { admin: ADMIN, id: instrumentIdText('posters', 'a/b') },
        meta: { values: { [NFT_NAME_KEY]: 'x', 'cip-133/nft-content-hash': `sha256:${'0a'.repeat(32)}` } },
      },
    });
    assert.deepEqual(publicFetchProblems(ADMIN, [OPERATOR], result), []);
  });
});

describe('credentials', () => {
  it('staticAuth gives one party its credentials, and several parties only shared ones', () => {
    const auth = staticAuth({
      [ADMIN]: { userId: 'm2m', token: 't' },
      [OPERATOR]: { userId: 'm2m', token: 't' },
      [ALICE]: { userId: 'alice-user', token: 'a' },
    });
    assert.deepEqual(auth([ALICE]), { userId: 'alice-user', token: 'a' });
    assert.deepEqual(auth([ADMIN, OPERATOR]), { userId: 'm2m', token: 't' });
    assert.throws(() => auth([ADMIN, ALICE]), /need the same credentials/);
    assert.throws(() => auth([BOB]), /no credentials/);
  });

  it('reads one shared user, or credentials per party, from the environment', () => {
    const shared = authFromEnv({ LEDGER_API_TOKEN: 't', LEDGER_API_USER_ID: 'u' });
    assert.deepEqual(shared.auth([ALICE]), { userId: 'u', token: 't' });
    const perParty = authFromEnv({ LEDGER_API_CREDENTIALS: JSON.stringify({ [ALICE]: { userId: 'a', token: 'x' } }) });
    assert.deepEqual(perParty.credentialsOf(ALICE), { userId: 'a', token: 'x' });
    assert.throws(() => authFromEnv({ LEDGER_API_CREDENTIALS: '{}', LEDGER_API_TOKEN: 't' }), /not both/);
    assert.throws(() => authFromEnv({ LEDGER_API_CREDENTIALS: 'nope' }), /not JSON/);
  });

  it('loads the run and verify configuration', () => {
    const env = {
      LEDGER_API_URL: 'http://localhost:3975',
      EVIDENCE_ADMIN_PARTY: ADMIN,
      EVIDENCE_OPERATOR_PARTY: OPERATOR,
      EVIDENCE_HOLDER_A_PARTY: ALICE,
      EVIDENCE_HOLDER_B_PARTY: BOB,
    };
    const run = loadEvidenceCliConfig('run', env);
    assert.deepEqual(run.parties, PARTIES);
    assert.equal(run.registryUrl, undefined);
    assert.deepEqual(run.adminCredentials, {});
    assert.equal(loadEvidenceCliConfig('run', { ...env, REGISTRY_URL: 'http://r' }).registryUrl, 'http://r');
    assert.throws(() => loadEvidenceCliConfig('run', { ...env, EVIDENCE_HOLDER_B_PARTY: ALICE }), /distinct/);
    assert.throws(() => loadEvidenceCliConfig('run', { ...env, EVIDENCE_SOULBOUND_COLLECTION: 'x' }), /both/);
    assert.throws(() => loadEvidenceCliConfig('run', { ...env, LEDGER_API_URL: '' }), /LEDGER_API_URL must be set/);

    const verify = loadEvidenceCliConfig('verify', {
      LEDGER_API_URL: 'http://localhost:3975',
      VERIFIER_PARTY: VERIFIER,
      REQUIRED_SIGNATORIES: ` ${OPERATOR} ,`,
    });
    assert.equal(verify.verifier, VERIFIER);
    assert.deepEqual(verify.requiredSignatories, [OPERATOR]);
    assert.equal(verify.acceptedPackageIds, undefined);
    assert.deepEqual(
      loadEvidenceCliConfig('verify', {
        LEDGER_API_URL: 'http://localhost:3975',
        VERIFIER_PARTY: VERIFIER,
        ACCEPTED_PACKAGE_IDS: 'a, b,',
      }).acceptedPackageIds,
      ['a', 'b']
    );
  });
});

describe('parseRunArgs', () => {
  it('takes at most one --out with a file, and nothing else', () => {
    assert.deepEqual(parseRunArgs([]), {});
    assert.deepEqual(parseRunArgs(['--out', 'evidence.json']), { out: 'evidence.json' });
    assert.throws(() => parseRunArgs(['--out']), /--out needs a file/);
    assert.throws(() => parseRunArgs(['--out', '']), /--out needs a file/);
    assert.throws(() => parseRunArgs(['--out', '--json']), /--out needs a file/);
    assert.throws(() => parseRunArgs(['--out', 'a.json', '--out', 'b.json']), /--out is given twice/);
    assert.throws(() => parseRunArgs(['--ouf', 'a.json']), /unexpected argument --ouf/);
    assert.throws(() => parseRunArgs(['evidence.json']), /unexpected argument evidence.json/);
  });
});

describe('openOutput', () => {
  it('opens the path as given, through symlinks, and refuses one that cannot take the report', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'evidence-out-'));
    try {
      const fresh = await openOutput(join(dir, 'new.json'));
      await fresh.close();
      const existing = join(dir, 'existing.json');
      await writeFile(existing, 'keep');
      const handle = await openOutput(existing);
      await handle.close();
      assert.equal(await readFile(existing, 'utf8'), 'keep', 'opening does not truncate');
      // A path through a symlink then `..` is opened where the operating system resolves it, not lexically (`join` would
      // collapse the `..`, so the path is built as a string).
      await mkdir(join(dir, 'real', 'sub'), { recursive: true });
      await symlink(join(dir, 'real', 'sub'), join(dir, 'link'));
      const viaLink = await openOutput(`${join(dir, 'link')}/../through-link.json`);
      await viaLink.close();
      await stat(join(dir, 'real', 'through-link.json'));
      await assert.rejects(openOutput(dir), /EISDIR/);
      await assert.rejects(openOutput(join(dir, 'new.json') + '/'), /ENOTDIR|EISDIR/);
      await assert.rejects(openOutput(join(dir, 'missing', 'x.json')), /ENOENT/);
      if (process.getuid?.() !== 0) {
        await chmod(existing, 0o444);
        await assert.rejects(openOutput(existing), /EACCES/);
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('refusalOf', () => {
  it("takes the JSON API's cause, else its body", () => {
    const cause = refusalOf(new LedgerApiError('x', 400, JSON.stringify({ code: 'DAML_FAILURE', cause: 'no' })));
    assert.deepEqual(cause, { status: 400, error: 'no' });
    assert.deepEqual(refusalOf(new LedgerApiError('x', 502, 'bad gateway')), { status: 502, error: 'bad gateway' });
    assert.deepEqual(refusalOf(new Error('down')), { status: undefined, error: 'down' });
  });
});

/** Makes the simulated participant answer `reference` for the reference package, keeping its other answers. */
function vetReference(ledger: SimulatedLedger, reference: (typeof ledger.vetted)[number]) {
  ledger.vetted = [reference, ...ledger.vetted.filter((r) => r.packageName !== REFERENCE_PACKAGE_NAME)];
}

/** Makes the simulated participant answer `version` for the V2 transfer-instruction interface package. */
function vetTransferInstruction(ledger: SimulatedLedger, version: string) {
  ledger.vetted = ledger.vetted.map((reference) =>
    reference.packageName === TRANSFER_INSTRUCTION_V2_PACKAGE_NAME
      ? { ...reference, packageId: 'c'.repeat(64), packageVersion: version }
      : reference
  );
}

/** The `Nft_PublicFetch` submissions the simulated ledger received after `from` submissions. */
const submissionsSince = (ledger: SimulatedLedger, from: number) => ledger.submittedPreferences.length - from;

function setup() {
  const ledger = new SimulatedLedger();
  const registry = inProcessRegistry(new Registry({ ledger, adminParty: ADMIN, operators: [OPERATOR] }));
  const options = {
    ledgerApiUrl: 'http://ledger.invalid',
    auth: () => ({ userId: 'user', token: 'token' }),
    parties: PARTIES,
    registry,
    fetch: ledger.fetch,
    visibilityTimeoutMs: 0,
  };
  return { ledger, options };
}

describe('runEvidence against a simulated ledger', () => {
  it('mints, accepts, transfers, and records the soulbound refusal', async () => {
    const { ledger, options } = setup();
    const report = await runEvidence(options);

    assert.equal(report.format, EVIDENCE_FORMAT);
    assert.deepEqual(
      report.steps.map((step) => step.name),
      [
        'create-rules',
        'declare-collection:m1-evidence-transferable',
        'declare-collection:m1-evidence-soulbound',
        'offer-mint:transferable',
        'offer-mint:soulbound',
        'accept-mint:transferable',
        'accept-mint:soulbound',
        'transfer-offer:transferable',
        'accept-transfer:transferable',
      ]
    );
    const updateIds = report.steps.map((step) => step.updateId);
    assert.equal(new Set(updateIds).size, updateIds.length, 'each step has its own update');

    assert.deepEqual(
      report.mintedItems.map((item) => [item.label, item.owner]),
      [
        ['transferable', ALICE],
        ['soulbound', ALICE],
      ]
    );
    assert.ok(report.mintedItems.every((item) => item.createdEventBlob.startsWith('blob-of-')));
    assert.notEqual(report.mintedItems[0]?.instrumentId.id, report.mintedItems[1]?.instrumentId.id);

    assert.equal(report.soulboundTransferRefused.registry.status, 400);
    assert.match(report.soulboundTransferRefused.registry.error, /soulbound/);
    assert.equal(report.soulboundTransferRefused.ledger.status, 400);
    assert.match(report.soulboundTransferRefused.ledger.error, /soulbound item cannot be transferred/);

    assert.equal(report.reviewerPack.format, REVIEWER_PACK_FORMAT);
    assert.deepEqual(report.reviewerPack.requiredSignatories, [OPERATOR]);
    assert.deepEqual(
      report.reviewerPack.items.map((item) => [item.label, item.owner]),
      [
        ['transferable', BOB],
        ['soulbound', ALICE],
      ]
    );
    // The reviewer pack holds active contracts only.
    for (const item of report.reviewerPack.items) {
      assert.ok(ledger.contracts.some((c) => c.contractId === item.contractId));
    }
  });

  it('reuses the rules and the collections on a second run', async () => {
    const { options } = setup();
    await runEvidence(options);
    const second = await runEvidence(options);
    assert.equal(second.steps[0]?.name, 'rules');
    assert.equal(second.steps[0]?.updateId, undefined);
    assert.ok(!second.steps.some((step) => step.name.startsWith('declare-collection')));
    assert.equal(second.reviewerPack.items.length, 2);
  });

  it('shows the offer and its acceptance when holder B has pre-approved the registry', async () => {
    const { ledger, options } = setup();
    ledger.contracts.push(preapproval('p-b', PARTIES.holderB));
    const kinds: unknown[] = [];
    const registry: typeof options.registry = async (request) => {
      const reply = await options.registry(request);
      if (request.path.endsWith('/transfer-factory') && reply.status === 200) {
        kinds.push((reply.body as { transferKind: string }).transferKind);
      }
      return reply;
    };
    const report = await runEvidence({ ...options, registry });
    assert.deepEqual(kinds, ['direct']);
    const steps = report.steps.map((step) => step.name);
    assert.ok(steps.includes('transfer-offer:transferable') && steps.includes('accept-transfer:transferable'));
  });

  it('declares and mints a collection whose id is __proto__', async () => {
    const { ledger, options } = setup();
    const report = await runEvidence({
      ...options,
      collections: { transferable: '__proto__', soulbound: 'constructor' },
    });
    const policies = ledger.contracts
      .filter((c) => c.templateId.endsWith(':NftHolding'))
      .map((c) => (c.payload as { nft: { uniqueness: unknown } }).nft.uniqueness);
    assert.deepEqual(policies, ['NftUniqueness_Policy', 'NftUniqueness_Policy']);
    assert.ok(report.steps.some((step) => step.name === 'declare-collection:__proto__'));
    assert.ok(report.steps.some((step) => step.name === 'declare-collection:constructor'));
    assert.equal(report.reviewerPack.items.length, 2);
  });

  for (const [what, reply] of [
    ['builds the transfer', { status: 200, body: { factoryId: 'f', transferKind: 'direct', choiceContext: {} } }],
    ['cannot read the ledger', { status: 500, body: { error: 'the registry cannot read the ledger' } }],
    [
      'refuses for another reason',
      { status: 400, body: { error: 'choiceArguments.expectedAdmin: is not this registry' } },
    ],
  ] as const) {
    it(`fails when the registry ${what} for the soulbound item`, async () => {
      const { ledger, options } = setup();
      const soulboundIds = () =>
        new Set(
          ledger.contracts
            .filter((c) => (c.payload as { nft?: { mode?: string } }).nft?.mode === 'NftMode_Soulbound')
            .map((c) => c.contractId)
        );
      const registry: typeof options.registry = async (request) => {
        const transfer = (request.body as { choiceArguments?: { transfer?: { inputHoldingCids?: string[] } } })
          ?.choiceArguments?.transfer;
        const input = transfer?.inputHoldingCids?.[0];
        if (request.path.endsWith('/transfer-factory') && input !== undefined && soulboundIds().has(input)) {
          return reply;
        }
        return options.registry(request);
      };
      // Were the run to go on to the ledger, this ledger would accept the transfer: the run must stop first.
      ledger.acceptsSoulboundTransfers = true;
      await assert.rejects(runEvidence({ ...options, registry }), (error) => {
        assert.ok(error instanceof EvidenceError);
        assert.match(error.message, /registry transfer factory for the soulbound item: HTTP/);
        assert.ok(error.message.includes(`expected HTTP 400 ${SOULBOUND_TRANSFER_REFUSAL}`));
        return true;
      });
    });
  }

  it('waits for a registry that does not see the soulbound item yet', async () => {
    const { ledger, options } = setup();
    let soulboundRequests = 0;
    const registry: typeof options.registry = async (request) => {
      const input = (request.body as { choiceArguments?: { transfer?: { inputHoldingCids?: string[] } } })
        ?.choiceArguments?.transfer?.inputHoldingCids?.[0];
      const soulbound = ledger.contracts.some(
        (c) => c.contractId === input && (c.payload as { nft?: { mode?: string } }).nft?.mode === 'NftMode_Soulbound'
      );
      if (request.path.endsWith('/transfer-factory') && soulbound) {
        soulboundRequests += 1;
        if (soulboundRequests === 1) {
          return {
            status: 400,
            body: { error: 'choiceArguments.transfer.inputHoldingCids: is not an active item of this registry' },
          };
        }
      }
      return options.registry(request);
    };
    const report = await runEvidence({ ...options, registry, visibilityTimeoutMs: 10_000 });
    assert.equal(soulboundRequests, 2);
    assert.deepEqual(report.soulboundTransferRefused.registry, { status: 400, error: SOULBOUND_TRANSFER_REFUSAL });
  });

  it('fails when the ledger refuses the soulbound transfer for another reason that mentions soulbound', async () => {
    const { ledger, options } = setup();
    ledger.soulboundTransferRefusal = 'No actAs right for soulbound-holder::fixture';
    await assert.rejects(runEvidence(options), (error) => {
      assert.ok(error instanceof EvidenceError);
      assert.match(error.message, /refused the soulbound transfer for another reason: .*No actAs right/);
      return true;
    });
  });

  it('fails when the ledger lets the soulbound item move', async () => {
    const { ledger, options } = setup();
    ledger.acceptsSoulboundTransfers = true;
    await assert.rejects(runEvidence(options), (error) => {
      assert.ok(error instanceof EvidenceError);
      assert.match(error.message, /accepted a transfer of the soulbound item/);
      return true;
    });
  });
});

describe('verifyReviewerPack against a simulated ledger', () => {
  it('passes every item of the pack, as a party with no stake in them', async () => {
    const { ledger, options } = setup();
    const report = await runEvidence(options);
    const pack = parseReviewerPack(JSON.parse(JSON.stringify(report)));
    const verification = await verifyReviewerPack(pack, {
      ledgerApiUrl: 'http://ledger.invalid',
      auth: () => ({}),
      verifier: VERIFIER,
      fetch: ledger.fetch,
    });
    assert.equal(verification.passed, true);
    assert.deepEqual(
      verification.items.map((item) => [item.label, item.passed]),
      [
        ['transferable', true],
        ['soulbound', true],
      ]
    );
    assert.match(formatVerificationReport(verification), /^PASS {2}transferable/m);
  });

  it('fails an item the required signatory did not sign, and an item no longer active', async () => {
    const { ledger, options } = setup();
    const report = await runEvidence(options);
    const pack = { ...report.reviewerPack, items: [...report.reviewerPack.items, report.mintedItems[0]!] };
    const verification = await verifyReviewerPack(pack, {
      ledgerApiUrl: 'http://ledger.invalid',
      auth: () => ({}),
      verifier: VERIFIER,
      // The transferable item is held by BOB and not revocable, so BOB signed it; ALICE signed neither item.
      requiredSignatories: [ALICE],
      fetch: ledger.fetch,
    });
    assert.equal(verification.passed, false);
    assert.deepEqual(verification.items[0]?.problems, [`signatories: '${ALICE}' did not sign the holding`]);
    assert.match(verification.items[2]?.problems[0] ?? '', /^Nft_PublicFetch refused \(HTTP 400\)/);
    assert.deepEqual(
      verification.items.map((item) => item.submission),
      ['committed', 'committed', 'refused']
    );
    assert.match(formatVerificationReport(verification), /Verification failed\.\n$/);
  });

  it('classifies a failed Nft_PublicFetch: a 4xx other than 408 is refused, anything else is unknown', () => {
    assert.equal(submissionOutcomeOf(400), 'refused');
    assert.equal(submissionOutcomeOf(404), 'refused');
    assert.equal(submissionOutcomeOf(409), 'refused');
    assert.equal(submissionOutcomeOf(408), 'unknown');
    assert.equal(submissionOutcomeOf(500), 'unknown');
    assert.equal(submissionOutcomeOf(503), 'unknown');
    assert.equal(submissionOutcomeOf(undefined), 'unknown');
  });

  for (const failure of ['no answer', 'HTTP 503', 'HTTP 408'] as const) {
    it(`reports an Nft_PublicFetch with ${failure} as unknown, not refused`, async () => {
      const { ledger, options } = setup();
      const report = await runEvidence(options);
      const failing: typeof fetch = async (input, init) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        if (
          url.endsWith('/v2/commands/submit-and-wait-for-transaction') &&
          String(init?.body).includes('Nft_PublicFetch')
        ) {
          if (failure === 'no answer') throw new TypeError('fetch failed: connection reset');
          const status = failure === 'HTTP 503' ? 503 : 408;
          return new Response(JSON.stringify({ code: 'SIMULATED', cause: 'simulated' }), { status });
        }
        return ledger.fetch(input, init);
      };
      const verification = await verifyReviewerPack(report.reviewerPack, {
        ledgerApiUrl: 'http://ledger.invalid',
        auth: () => ({}),
        verifier: VERIFIER,
        fetch: failing,
      });
      assert.equal(verification.passed, false);
      for (const item of verification.items) {
        assert.equal(item.submission, 'unknown');
        assert.equal(item.updateId, undefined);
        assert.match(
          item.problems[0] ?? '',
          new RegExp(`^Nft_PublicFetch outcome unknown \\(${failure}\\), the participant may have committed it`)
        );
      }
    });
  }

  it('reports an item it has no credentials for as not submitted, and keeps the items before it', async () => {
    const { ledger, options } = setup();
    const report = await runEvidence(options);
    let fetches = 0;
    let submitting = false;
    const verification = await verifyReviewerPack(report.reviewerPack, {
      ledgerApiUrl: 'http://ledger.invalid',
      auth: () => {
        if (submitting) throw new Error('the token has expired');
        return {};
      },
      verifier: VERIFIER,
      fetch: async (input, init) => {
        if (String(init?.body).includes('Nft_PublicFetch')) {
          fetches += 1;
          submitting = true;
        }
        return ledger.fetch(input, init);
      },
    });
    assert.equal(fetches, 1, 'nothing was sent for the second item');
    assert.equal(verification.passed, false);
    const [first, second] = verification.items;
    assert.equal(first?.passed, true);
    assert.equal(first?.submission, 'committed');
    assert.equal(second?.submission, 'not submitted');
    assert.equal(second?.updateId, undefined);
    assert.deepEqual(second?.problems, [
      `Nft_PublicFetch not submitted: no credentials for ${VERIFIER}: the token has expired`,
    ]);
  });

  it('fails an item whose mode or owner is not what the pack claims', async () => {
    const { ledger, options } = setup();
    const report = await runEvidence(options);
    const [transferable, soulbound] = report.reviewerPack.items;
    const pack = {
      ...report.reviewerPack,
      items: [
        // Label and mode agree, so only the ledger can tell the claim is wrong.
        { ...transferable!, label: 'soulbound' as const, mode: 'NftMode_Soulbound' as const },
        { ...soulbound!, owner: BOB },
      ],
    };
    const verification = await verifyReviewerPack(pack, {
      ledgerApiUrl: 'http://ledger.invalid',
      auth: () => ({}),
      verifier: VERIFIER,
      fetch: ledger.fetch,
    });
    assert.equal(verification.passed, false);
    assert.deepEqual(verification.items[0]?.problems, [
      'mode: the ledger reports NftMode_Transferable, the pack names NftMode_Soulbound',
    ]);
    assert.deepEqual(verification.items[1]?.problems, [
      `account.owner: the ledger reports ${ALICE}, the pack names another`,
    ]);
  });

  it('parses a pack on its own or inside a report, and refuses a pack without blobs', () => {
    const item = {
      label: 'soulbound',
      mode: 'NftMode_Soulbound',
      owner: ALICE,
      signatories: [ADMIN, OPERATOR],
      contractId: 'c',
      templateId: 't',
      synchronizerId: 's',
      createdEventBlob: 'b',
      instrumentId: { admin: ADMIN, id: 'i' },
    };
    const pack = { format: REVIEWER_PACK_FORMAT, admin: ADMIN, requiredSignatories: [OPERATOR], items: [item] };
    assert.equal(parseReviewerPack(pack).admin, ADMIN);
    assert.equal(parseReviewerPack({ reviewerPack: pack }).items.length, 1);
    assert.throws(
      () => parseReviewerPack({ ...pack, items: [{ ...item, createdEventBlob: '' }] }),
      /item 0 has no createdEventBlob/
    );
    assert.throws(() => parseReviewerPack({ format: 'other' }), /not a reviewer pack/);
  });

  it('refuses an item without an owner or signatories, or whose label and mode are missing or disagree', () => {
    const item = {
      label: 'soulbound',
      mode: 'NftMode_Soulbound',
      owner: ALICE,
      signatories: [ADMIN, OPERATOR],
      contractId: 'c',
      templateId: 't',
      synchronizerId: 's',
      createdEventBlob: 'b',
      instrumentId: { admin: ADMIN, id: 'i' },
    };
    const packOf = (changed: Record<string, unknown>) => ({
      format: REVIEWER_PACK_FORMAT,
      admin: ADMIN,
      requiredSignatories: [OPERATOR],
      items: [{ ...item, ...changed }],
    });
    const { owner: _owner, ...noOwner } = item;
    const { mode: _mode, ...noMode } = item;
    assert.throws(() => parseReviewerPack({ ...packOf({}), items: [noOwner] }), /item 0 has no owner/);
    assert.throws(() => parseReviewerPack(packOf({ owner: '' })), /item 0 has no owner/);
    for (const signatories of [undefined, [], [ADMIN, ''], ADMIN, [null]]) {
      assert.throws(() => parseReviewerPack(packOf({ signatories })), /item 0 has no signatories/);
    }
    assert.throws(
      () => parseReviewerPack({ ...packOf({}), items: [noMode] }),
      /item 0 is labelled soulbound, so its mode must be NftMode_Soulbound/
    );
    assert.throws(
      () => parseReviewerPack(packOf({ mode: 'NftMode_Transferable' })),
      /item 0 is labelled soulbound, so its mode must be NftMode_Soulbound/
    );
    assert.throws(
      () => parseReviewerPack(packOf({ label: 'revocable' })),
      /item 0 has label revocable, not transferable or soulbound/
    );
    assert.throws(() => parseReviewerPack(packOf({ label: 'toString' })), /item 0 has label toString/);
    assert.equal(parseReviewerPack(packOf({ label: 'transferable', mode: 'NftMode_Transferable' })).items.length, 1);
  });

  it('fails an item whose pack names no mode, owner or signatories, before submitting anything', async () => {
    const { ledger, options } = setup();
    const report = await runEvidence(options);
    const [transferable, soulbound] = report.reviewerPack.items;
    const { mode: _mode, ...noMode } = transferable!;
    const { owner: _owner, signatories: _signatories, ...noOwner } = soulbound!;
    const asked = ledger.packageRequests.length;
    const submitted = ledger.submittedPreferences.length;
    const verification = await verifyReviewerPack(
      { ...report.reviewerPack, items: [noMode, noOwner] as unknown as typeof report.reviewerPack.items },
      { ledgerApiUrl: 'http://ledger.invalid', auth: () => ({}), verifier: VERIFIER, fetch: ledger.fetch }
    );
    assert.equal(verification.passed, false);
    assert.deepEqual(verification.items[0]?.problems, [
      'label: transferable stands for NftMode_Transferable, the pack names (none)',
    ]);
    assert.deepEqual(verification.items[1]?.problems, [
      'owner: the pack names none',
      'signatories: the pack names none',
    ]);
    assert.deepEqual(
      verification.items.map((item) => item.submission),
      ['not submitted', 'not submitted']
    );
    assert.equal(submissionsSince(ledger, submitted), 0, 'nothing was submitted');
    // The preferred-packages request names only parties: no owner, and no null for a missing one.
    const parties = (ledger.packageRequests[asked] ?? []).flatMap((requirement) => requirement.parties);
    assert.ok(parties.every((party) => typeof party === 'string' && party !== ''));
    assert.deepEqual([...new Set(parties)], [VERIFIER, ADMIN, OPERATOR, BOB]);
  });

  for (const synchronizerId of [undefined, '']) {
    it(`refuses items whose synchronizer is ${JSON.stringify(synchronizerId)}, before asking or submitting`, async () => {
      const { ledger, options } = setup();
      const report = await runEvidence(options);
      const items = report.reviewerPack.items.map((item) => ({ ...item, synchronizerId }));
      const asked = ledger.packageRequests.length;
      const submitted = ledger.submittedPreferences.length;
      await assert.rejects(
        verifyReviewerPack(
          { ...report.reviewerPack, items: items as typeof report.reviewerPack.items },
          { ledgerApiUrl: 'http://ledger.invalid', auth: () => ({}), verifier: VERIFIER, fetch: ledger.fetch }
        ),
        /item 0 has no synchronizerId/
      );
      assert.equal(ledger.packageRequests.length, asked, 'nothing was asked');
      assert.equal(submissionsSince(ledger, submitted), 0, 'nothing was submitted');
    });
  }

  it('fails an item whose pack names no contract, blob or instrument, before submitting anything', async () => {
    const { ledger, options } = setup();
    const report = await runEvidence(options);
    const [transferable, soulbound] = report.reviewerPack.items;
    const { contractId: _contractId, createdEventBlob: _blob, instrumentId: _instrumentId, ...bare } = transferable!;
    const submitted = ledger.submittedPreferences.length;
    const verification = await verifyReviewerPack(
      { ...report.reviewerPack, items: [bare, soulbound] as unknown as typeof report.reviewerPack.items },
      { ledgerApiUrl: 'http://ledger.invalid', auth: () => ({}), verifier: VERIFIER, fetch: ledger.fetch }
    );
    assert.equal(verification.passed, false);
    assert.deepEqual(verification.items[0]?.problems, [
      'contractId: the pack names none',
      'createdEventBlob: the pack names none',
      'instrumentId.id: the pack names none',
    ]);
    assert.equal(submissionsSince(ledger, submitted), 0, 'nothing was submitted');
  });

  // Each answers the first item's submission, already committed, with something the verifier cannot check.
  const malformed: [string, (transaction: Record<string, unknown>) => void, RegExp][] = [
    ['no events', (transaction) => delete transaction.events, /could not be checked: /],
    ['no result', (transaction) => (transaction.events = []), /reports no Nft_PublicFetch result$/],
    ['an empty result', (transaction) => setResult(transaction, {}), /the result names no signatories$/],
    ['a result without views', (transaction) => setResult(transaction, { signatories: [ADMIN] }), /not be checked: /],
  ];
  function setResult(transaction: Record<string, unknown>, exerciseResult: unknown) {
    for (const event of transaction.events as { ExercisedEvent?: { exerciseResult?: unknown } }[]) {
      if (event.ExercisedEvent !== undefined) event.ExercisedEvent.exerciseResult = exerciseResult;
    }
  }
  for (const [name, change, problem] of malformed) {
    it(`keeps the update id of a committed Nft_PublicFetch answered with ${name}, and verifies the rest`, async () => {
      const { ledger, options } = setup();
      const report = await runEvidence(options);
      let updateId: unknown;
      const changing: typeof fetch = async (input, init) => {
        const response = await ledger.fetch(input, init);
        if (updateId !== undefined || !String(init?.body).includes('Nft_PublicFetch')) return response;
        const answer = (await response.json()) as { transaction: Record<string, unknown> };
        updateId = answer.transaction.updateId;
        change(answer.transaction);
        return new Response(JSON.stringify(answer), { status: 200 });
      };
      const verification = await verifyReviewerPack(report.reviewerPack, {
        ledgerApiUrl: 'http://ledger.invalid',
        auth: () => ({}),
        verifier: VERIFIER,
        fetch: changing,
      });
      assert.equal(verification.passed, false);
      const [first, second] = verification.items;
      assert.equal(first?.passed, false);
      assert.equal(first?.submission, 'committed');
      assert.equal(typeof first?.updateId, 'string');
      assert.equal(first?.updateId, updateId);
      assert.equal(first?.problems.length, 1);
      assert.match(first?.problems[0] ?? '', problem);
      assert.equal(second?.passed, true);
      assert.match(formatVerificationReport(verification), /Verification failed\.\n$/);
    });
  }

  it('fails an item whose label stands for another mode than the one it names, before submitting anything', async () => {
    const { ledger, options } = setup();
    const report = await runEvidence(options);
    const [transferable, soulbound] = report.reviewerPack.items;
    const submitted = ledger.submittedPreferences.length;
    const verification = await verifyReviewerPack(
      // The mode is the transferable item's real one, so the ledger's mode check alone would pass it.
      { ...report.reviewerPack, items: [{ ...transferable!, label: 'soulbound' }, soulbound!] },
      { ledgerApiUrl: 'http://ledger.invalid', auth: () => ({}), verifier: VERIFIER, fetch: ledger.fetch }
    );
    assert.equal(verification.passed, false);
    assert.equal(verification.items[0]?.passed, false);
    assert.deepEqual(verification.items[0]?.problems, [
      'label: soulbound stands for NftMode_Soulbound, the pack names NftMode_Transferable',
    ]);
    assert.deepEqual(verification.items[1]?.problems, [
      'not verified: item 0 of the pack was refused before submission',
    ]);
    assert.equal(submissionsSince(ledger, submitted), 0, 'nothing was submitted');
    const text = formatVerificationReport(verification);
    assert.doesNotMatch(text, /^PASS/m);
    assert.match(text, /^FAIL {2}soulbound /m);
  });

  it('fails an item whose pack understates its signatories, against what the ledger reports', async () => {
    const { ledger, options } = setup();
    const report = await runEvidence(options);
    const [transferable, soulbound] = report.reviewerPack.items;
    const verification = await verifyReviewerPack(
      { ...report.reviewerPack, items: [{ ...transferable!, signatories: [ADMIN, OPERATOR] }, soulbound!] },
      { ledgerApiUrl: 'http://ledger.invalid', auth: () => ({}), verifier: VERIFIER, fetch: ledger.fetch }
    );
    assert.equal(verification.passed, false);
    assert.deepEqual(verification.items[0]?.problems, [
      `signatories: the ledger reports ${[ADMIN, BOB, OPERATOR].sort().join(', ')}, the pack names ` +
        `${[ADMIN, OPERATOR].sort().join(', ')}`,
    ]);
    assert.equal(verification.items[0]?.submission, 'committed');
    assert.equal(verification.items[1]?.passed, true);
  });
});

const OLD_PACKAGE_ID = 'a'.repeat(64);

describe('package versions', () => {
  it('compares Daml package versions numerically', () => {
    assert.equal(compareVersions('0.0.2', '0.0.2'), 0);
    assert.equal(compareVersions('0.0.10', '0.0.9'), 1);
    assert.equal(compareVersions('0.0.1', '0.0.2'), -1);
    assert.equal(compareVersions('1.0', '1.0.0'), 0);
    assert.equal(compareVersions('1.0.1', '1.0'), 1);
    assert.throws(() => compareVersions('0.0.2-rc1', '0.0.2'), /not a Daml package version/);
    assert.throws(() => compareVersions('', '0.0.2'), /not a Daml package version/);
  });

  it('names a version older than the minimum, and a missing one', () => {
    const requirement = { packageName: 'p', minVersion: '0.0.2', parties: [ADMIN] };
    assert.deepEqual(packageProblems(requirement, { packageId: 'x', packageName: 'p', packageVersion: '0.0.3' }), []);
    assert.match(
      packageProblems(requirement, { packageId: 'x', packageName: 'p', packageVersion: '0.0.1' })[0] ?? '',
      /would run v0\.0\.1 \(x\), older than v0\.0\.2/
    );
    assert.deepEqual(packageProblems(requirement, undefined), ['p: the participant named no version']);
  });

  it('names a version the participant reports that is not a Daml package version, instead of throwing', () => {
    const reference = { packageId: 'x', packageName: 'p', packageVersion: '0.0.3-snapshot' };
    for (const requirement of [
      { packageName: 'p', minVersion: '0.0.2', parties: [ADMIN] },
      { packageName: 'p', exactVersion: '0.0.3', exactPackageId: 'x', reason: 'the reason', parties: [ADMIN] },
    ]) {
      assert.deepEqual(packageProblems(requirement, reference), ['p: not a Daml package version: "0.0.3-snapshot"']);
    }
  });

  it('names any version other than an exact one, as written, older or newer, with the reason', () => {
    const requirement = {
      packageName: 'p',
      exactVersion: '0.0.1',
      exactPackageId: 'x',
      reason: 'the reason',
      parties: [ADMIN],
    };
    assert.deepEqual(packageProblems(requirement, { packageId: 'x', packageName: 'p', packageVersion: '0.0.1' }), []);
    for (const version of ['0.0.1.0', '0.0.2', '0.0.0']) {
      assert.deepEqual(packageProblems(requirement, { packageId: 'x', packageName: 'p', packageVersion: version }), [
        `p: the participant would run v${version} (x), not v0.0.1, the only version this code works with: ` +
          `the reason; v0.0.1 must be the newest version vetted for ${ADMIN}`,
      ]);
    }
    assert.deepEqual(packageProblems(requirement, { packageId: 'y', packageName: 'p', packageVersion: '0.0.1' }), [
      'p: the participant would run v0.0.1 (y), another build of that version than x, the only one this code works ' +
        'with: the reason',
    ]);
  });

  it('requires exactly the interface version the reference package implements', () => {
    const [, nftInterface] = verifierRequirements(VERIFIER, {
      format: REVIEWER_PACK_FORMAT,
      admin: ADMIN,
      requiredSignatories: [],
      items: [],
    });
    assert.equal(nftInterface?.packageName, NFT_INTERFACE_PACKAGE_NAME);
    assert.ok(nftInterface !== undefined && 'exactVersion' in nftInterface);
    assert.equal(nftInterface.exactVersion, NFT_INTERFACE_VERSION);
    assert.equal(nftInterface.exactPackageId, NFT_INTERFACE_PACKAGE_ID);
    assert.match(nftInterface.reason, /implements the Nft interface of exactly v0\.0\.1/);
  });

  it('keeps the minimum at or below the version NftProfileReference/daml.yaml builds', async () => {
    const yaml = await readFile(new URL('../../NftProfileReference/daml.yaml', import.meta.url), 'utf8');
    const built = /^version:\s*(\S+)\s*$/m.exec(yaml)?.[1];
    assert.ok(built !== undefined, 'daml.yaml has a version');
    assert.ok(compareVersions(REFERENCE_PACKAGE_MIN_VERSION, built) <= 0);
  });

  it('requires the interface version NftProfileReference/daml.yaml data-depends on', async () => {
    const yaml = await readFile(new URL('../../NftProfileReference/daml.yaml', import.meta.url), 'utf8');
    const dars = [...yaml.matchAll(new RegExp(`/${NFT_INTERFACE_PACKAGE_NAME}-(\\d+(?:\\.\\d+)*)\\.dar\\s*$`, 'gm'))];
    assert.equal(dars.length, 1, `daml.yaml data-depends on one ${NFT_INTERFACE_PACKAGE_NAME} dar`);
    assert.equal(dars[0]?.[1], NFT_INTERFACE_VERSION);
  });

  it('requires the interface package id that released-packages.json lists for that version', async () => {
    // The list is at the root of the public repository, and with its other templates in this one.
    const list = await Promise.any(
      ['../../released-packages.json', '../../scripts/nft-profile-public/released-packages.json'].map((path) =>
        readFile(new URL(path, import.meta.url), 'utf8')
      )
    );
    const { packages } = JSON.parse(list) as { packages: { name: string; version: string; packageId: string }[] };
    const entry = packages.find(
      ({ name, version }) => name === NFT_INTERFACE_PACKAGE_NAME && version === NFT_INTERFACE_VERSION
    );
    assert.equal(entry?.packageId, NFT_INTERFACE_PACKAGE_ID);
  });

  it('requires the transfer-instruction interface version NftProfileReference/daml.yaml data-depends on', async () => {
    const yaml = await readFile(new URL('../../NftProfileReference/daml.yaml', import.meta.url), 'utf8');
    const name = TRANSFER_INSTRUCTION_V2_PACKAGE_NAME;
    const dars = [...yaml.matchAll(new RegExp(`/${name}-(\\d+(?:\\.\\d+)*)\\.dar\\s*$`, 'gm'))];
    assert.equal(dars.length, 1, `daml.yaml data-depends on one ${name} dar`);
    assert.equal(dars[0]?.[1], TRANSFER_INSTRUCTION_V2_VERSION);
  });
});

describe('runEvidence: the package it runs', () => {
  it("records the packages and pins every submission, the wallets' included, to them", async () => {
    const { ledger, options } = setup();
    const report = await runEvidence(options);
    assert.deepEqual(report.packages, [
      { packageId: PACKAGE_ID, packageName: REFERENCE_PACKAGE_NAME, packageVersion: '0.1.0' },
      {
        packageId: TRANSFER_INSTRUCTION_V2_PACKAGE_ID,
        packageName: TRANSFER_INSTRUCTION_V2_PACKAGE_NAME,
        packageVersion: TRANSFER_INSTRUCTION_V2_VERSION,
      },
    ]);
    assert.ok(ledger.submittedPreferences.length >= report.steps.length);
    for (const preference of ledger.submittedPreferences) {
      assert.deepEqual(preference, [PACKAGE_ID, TRANSFER_INSTRUCTION_V2_PACKAGE_ID]);
    }
  });

  it('records the signatories of every item, as the ledger reported them', async () => {
    const { options } = setup();
    const report = await runEvidence(options);
    assert.deepEqual(
      report.reviewerPack.items.map((item) => [item.label, item.signatories]),
      [
        ['transferable', [ADMIN, OPERATOR, BOB]],
        ['soulbound', [ADMIN, OPERATOR]],
      ]
    );
  });

  it('refuses a participant that would run another transfer-instruction interface version, before writing', async () => {
    const { ledger, options } = setup();
    vetTransferInstruction(ledger, '1.0.1');
    const plan = await planEvidence(options);
    assert.equal(plan.ready, false);
    assert.equal(plan.packages, null);
    assert.match(
      plan.problems[0] ?? '',
      new RegExp(
        `^${TRANSFER_INSTRUCTION_V2_PACKAGE_NAME}: the participant would run v1\\.0\\.1 .*, not v1\\.0\\.0, ` +
          'the only version this code works with: .*implements the V2 transfer-instruction interfaces of exactly v1\\.0\\.0'
      )
    );
    await assert.rejects(runEvidence(options), PackageResolutionError);
    assert.deepEqual(ledger.submittedPreferences, [], 'nothing was submitted');
    assert.deepEqual(ledger.contracts, []);
  });

  it('asks on no synchronizer, then records the one answered and pins every submission to it', async () => {
    const { ledger, options } = setup();
    const report = await runEvidence(options);
    assert.deepEqual(ledger.packageRequestSynchronizers, [undefined]);
    assert.equal(report.synchronizerId, SYNCHRONIZER_ID);
    assert.ok(ledger.submittedSynchronizers.length >= report.steps.length);
    for (const synchronizerId of ledger.submittedSynchronizers) assert.equal(synchronizerId, SYNCHRONIZER_ID);
    assert.ok(report.reviewerPack.items.every((item) => item.synchronizerId === SYNCHRONIZER_ID));
  });

  for (const answered of [null, '']) {
    it(`refuses a preferred-packages answer with no synchronizerId (${JSON.stringify(answered)}), before writing anything`, async () => {
      const { ledger, options } = setup();
      ledger.answeredSynchronizerId = answered;
      await assert.rejects(runEvidence(options), (error) => {
        assert.ok(error instanceof LedgerApiError);
        assert.match(error.message, /no synchronizerId/);
        return true;
      });
      assert.deepEqual(ledger.submittedSynchronizers, []);
      assert.deepEqual(ledger.contracts, []);
    });
  }

  it('refuses a participant that would run an older version, before writing anything', async () => {
    const { ledger, options } = setup();
    vetReference(ledger, { packageId: OLD_PACKAGE_ID, packageName: REFERENCE_PACKAGE_NAME, packageVersion: '0.0.1' });
    await assert.rejects(runEvidence(options), (error) => {
      assert.ok(error instanceof PackageResolutionError);
      assert.match(error.message, /would run v0\.0\.1/);
      return true;
    });
    assert.deepEqual(ledger.submittedPreferences, []);
    assert.deepEqual(ledger.contracts, []);
  });

  it('refuses a participant that has no version vetted for the parties', async () => {
    const { ledger, options } = setup();
    ledger.vetted = [];
    await assert.rejects(runEvidence(options), /found no vetted version/);
    assert.deepEqual(ledger.contracts, []);
  });

  it('asks for the reference and transfer-instruction packages for all four parties of the flow', async () => {
    const { ledger, options } = setup();
    await runEvidence(options);
    const parties = [ADMIN, OPERATOR, ALICE, BOB];
    assert.deepEqual(ledger.packageRequests[0], [
      { packageName: REFERENCE_PACKAGE_NAME, parties },
      { packageName: TRANSFER_INSTRUCTION_V2_PACKAGE_NAME, parties },
    ]);
  });

  it('throws a failure to ask (here HTTP 401) as it is, not as a vetting problem', async () => {
    const { ledger, options } = setup();
    ledger.preferredPackagesStatus = 401;
    await assert.rejects(runEvidence(options), (error) => {
      assert.ok(error instanceof LedgerApiError);
      assert.ok(!(error instanceof PackageResolutionError));
      assert.equal(error.status, 401);
      return true;
    });
    await assert.rejects(planEvidence(options), LedgerApiError);
    assert.deepEqual(ledger.contracts, []);
  });

  it('refuses an enforced-uniqueness collection before declaring or minting anything', async () => {
    const { ledger, options } = setup();
    await runEvidence({ ...options, collections: { transferable: 'a', soulbound: 'b' } });
    const rules = ledger.contracts.find((c) => c.templateId.endsWith(':NftRules'));
    (rules?.payload as { collections: [string, string | null][] }).collections.push(['e', 'NftUniqueness_Enforced']);
    const before = ledger.submittedPreferences.length;
    const contracts = ledger.contracts.map((c) => c.contractId);
    await assert.rejects(
      runEvidence({ ...options, collections: { transferable: 'new', soulbound: 'e' } }),
      /collection e declares enforced uniqueness/
    );
    assert.equal(ledger.submittedPreferences.length, before, 'nothing was submitted');
    assert.deepEqual(
      ledger.contracts.map((c) => c.contractId),
      contracts
    );
  });

  it('refuses two rules contracts of the registry and operator before writing', async () => {
    const { ledger, options } = setup();
    await runEvidence(options);
    const rules = ledger.contracts.find((c) => c.templateId.endsWith(':NftRules'));
    ledger.contracts.push({ ...rules!, contractId: 'second-rules' });
    const before = ledger.submittedPreferences.length;
    await assert.rejects(runEvidence(options), /2 rules contracts of this registry and operator/);
    assert.equal(ledger.submittedPreferences.length, before);
    assert.equal((await planEvidence(options)).ready, false);
  });

  it('names the package that created reused rules', async () => {
    const { ledger, options } = setup();
    await runEvidence(options);
    const rules = ledger.contracts.find((c) => c.templateId.endsWith(':NftRules'));
    assert.ok(rules !== undefined);
    rules.templateId = rules.templateId.replace(PACKAGE_ID, OLD_PACKAGE_ID);
    const second = await runEvidence(options);
    assert.equal(second.steps[0]?.name, 'rules');
    assert.equal(second.steps[0]?.reusedPackageId, OLD_PACKAGE_ID);
    assert.match(second.steps[0]?.description ?? '', /created under another package/);
  });
});

describe('planEvidence', () => {
  it('plans to create the rules and declare both collections, and writes nothing', async () => {
    const { ledger, options } = setup();
    const plan = await planEvidence({ ...options, now: () => new Date('2026-12-17T00:00:00Z') });
    assert.deepEqual(plan, {
      format: EVIDENCE_PLAN_FORMAT,
      generatedAt: '2026-12-17T00:00:00.000Z',
      packages: [
        { packageId: PACKAGE_ID, packageName: REFERENCE_PACKAGE_NAME, packageVersion: '0.1.0' },
        {
          packageId: TRANSFER_INSTRUCTION_V2_PACKAGE_ID,
          packageName: TRANSFER_INSTRUCTION_V2_PACKAGE_NAME,
          packageVersion: TRANSFER_INSTRUCTION_V2_VERSION,
        },
      ],
      synchronizerId: SYNCHRONIZER_ID,
      parties: PARTIES,
      collections: { transferable: 'm1-evidence-transferable', soulbound: 'm1-evidence-soulbound' },
      rules: null,
      collectionsToDeclare: ['m1-evidence-transferable', 'm1-evidence-soulbound'],
      problems: [],
      ready: true,
    });
    assert.deepEqual(ledger.submittedPreferences, []);
  });

  it('plans to reuse the rules and their collections after a run', async () => {
    const { ledger, options } = setup();
    await runEvidence(options);
    const rules = ledger.contracts.find((c) => c.templateId.endsWith(':NftRules'));
    const plan = await planEvidence(options);
    assert.deepEqual(plan.rules, {
      contractId: rules?.contractId,
      packageId: PACKAGE_ID,
      synchronizerId: SYNCHRONIZER_ID,
    });
    assert.deepEqual(plan.collectionsToDeclare, []);
    assert.equal(plan.ready, true);
  });

  it('reports an older package and an enforced-uniqueness collection as problems, not errors', async () => {
    const { ledger, options } = setup();
    await runEvidence({ ...options, collections: { transferable: 'a', soulbound: 'b' } });
    const rules = ledger.contracts.find((c) => c.templateId.endsWith(':NftRules'));
    (rules?.payload as { collections: [string, string | null][] }).collections.push(['c', 'NftUniqueness_Enforced']);
    vetReference(ledger, { packageId: OLD_PACKAGE_ID, packageName: REFERENCE_PACKAGE_NAME, packageVersion: '0.0.1' });
    const plan = await planEvidence({ ...options, collections: { transferable: 'c', soulbound: 'd' } });
    assert.equal(plan.ready, false);
    assert.equal(plan.packages, null);
    assert.equal(plan.synchronizerId, null);
    assert.deepEqual(plan.collectionsToDeclare, ['d']);
    assert.equal(plan.problems.length, 2);
    assert.match(plan.problems[0] ?? '', /would run v0\.0\.1/);
    assert.match(plan.problems[1] ?? '', /collection c declares enforced uniqueness/);
  });

  it('refuses the same id for both collections in the plan and the run, before writing', async () => {
    const { ledger, options } = setup();
    const collections = { transferable: 'x', soulbound: 'x' };
    const plan = await planEvidence({ ...options, collections });
    assert.equal(plan.ready, false);
    assert.deepEqual(plan.problems, ['the transferable and soulbound collections must differ (both are x)']);
    assert.deepEqual(plan.collectionsToDeclare, ['x']);
    await assert.rejects(runEvidence({ ...options, collections }), (error) => {
      assert.ok(error instanceof EvidenceError);
      assert.match(error.message, /collections must differ \(both are x\)/);
      return true;
    });
    assert.deepEqual(ledger.submittedPreferences, [], 'nothing was submitted');
    assert.deepEqual(ledger.contracts, []);
  });

  for (const [collectionId, problem] of [
    ['bad/id', "collectionId: must not contain '/'"],
    ['', 'collectionId: must be non-empty'],
  ] as const) {
    it(`refuses the collection id ${JSON.stringify(collectionId)} in the plan and the run, before writing`, async () => {
      const { ledger, options } = setup();
      const collections = { transferable: 'fine', soulbound: collectionId };
      const plan = await planEvidence({ ...options, collections });
      assert.equal(plan.ready, false);
      assert.deepEqual(plan.problems, [`collection ${JSON.stringify(collectionId)}: ${problem}`]);
      await assert.rejects(runEvidence({ ...options, collections }), EvidenceError);
      assert.deepEqual(ledger.submittedPreferences, [], 'nothing was submitted');
      assert.deepEqual(ledger.contracts, []);
    });
  }

  it('reports an invalid id of a collection the rules already declare', async () => {
    const { ledger, options } = setup();
    await runEvidence(options);
    const rules = ledger.contracts.find((c) => c.templateId.endsWith(':NftRules'));
    (rules?.payload as { collections: [string, string | null][] }).collections.push(['a/b', 'NftUniqueness_Policy']);
    const plan = await planEvidence({
      ...options,
      collections: { transferable: 'a/b', soulbound: 'm1-evidence-soulbound' },
    });
    assert.equal(plan.ready, false);
    assert.deepEqual(plan.collectionsToDeclare, []);
    assert.deepEqual(plan.problems, [`collection "a/b": collectionId: must not contain '/'`]);
  });
});

describe('collectionIdProblems (the Daml function, in TypeScript)', () => {
  it('requires a non-empty id with no slash, as parseNftInstrumentIdText does', () => {
    assert.deepEqual(collectionIdProblems('posters'), []);
    assert.deepEqual(collectionIdProblems(''), ['collectionId: must be non-empty']);
    assert.deepEqual(collectionIdProblems('a/b'), ["collectionId: must not contain '/'"]);
    assert.deepEqual(parseNftInstrumentIdText(instrumentIdText('posters', 'a/b')), {
      collectionId: 'posters',
      tokenId: 'a/b',
    });
    assert.equal(parseNftInstrumentIdText(instrumentIdText('', '7')), undefined);
  });
});

describe('verifyReviewerPack: the packages it runs', () => {
  it('pins Nft_PublicFetch to the reference and interface packages, and reports them', async () => {
    const { ledger, options } = setup();
    const report = await runEvidence(options);
    const before = ledger.submittedPreferences.length;
    const verification = await verifyReviewerPack(report.reviewerPack, {
      ledgerApiUrl: 'http://ledger.invalid',
      auth: () => ({}),
      verifier: VERIFIER,
      fetch: ledger.fetch,
    });
    assert.equal(verification.passed, true);
    assert.deepEqual(
      verification.packages.map((reference) => reference.packageId),
      [PACKAGE_ID, NFT_INTERFACE_PACKAGE_ID]
    );
    assert.deepEqual(verification.acceptedPackageIds, [PACKAGE_ID]);
    for (const preference of ledger.submittedPreferences.slice(before)) {
      assert.deepEqual(preference, [PACKAGE_ID, NFT_INTERFACE_PACKAGE_ID]);
    }
    assert.ok(verification.items.every((item) => item.templatePackageId === PACKAGE_ID));
    assert.match(formatVerificationReport(verification), /^Package: NftProfileReference-v01 v0\.1\.0 /m);
  });

  it("asks on the items' synchronizer, pins every Nft_PublicFetch to it, and reports it", async () => {
    const { ledger, options } = setup();
    const report = await runEvidence(options);
    const asked = ledger.packageRequestSynchronizers.length;
    const submitted = ledger.submittedSynchronizers.length;
    const verification = await verifyReviewerPack(report.reviewerPack, {
      ledgerApiUrl: 'http://ledger.invalid',
      auth: () => ({}),
      verifier: VERIFIER,
      fetch: ledger.fetch,
    });
    assert.equal(verification.passed, true);
    assert.equal(verification.format, VERIFICATION_REPORT_FORMAT);
    assert.equal(verification.synchronizerId, SYNCHRONIZER_ID);
    assert.deepEqual(ledger.packageRequestSynchronizers.slice(asked), [SYNCHRONIZER_ID]);
    assert.deepEqual(ledger.submittedSynchronizers.slice(submitted), [SYNCHRONIZER_ID, SYNCHRONIZER_ID]);
    assert.match(formatVerificationReport(verification), /^Synchronizer: sync::fixture$/m);
  });

  it('refuses a pack whose items span two synchronizers, before asking or submitting anything', async () => {
    const { ledger, options } = setup();
    const report = await runEvidence(options);
    const [transferable, soulbound] = report.reviewerPack.items;
    const pack = {
      ...report.reviewerPack,
      items: [transferable!, { ...soulbound!, synchronizerId: 'other::fixture' }],
    };
    const asked = ledger.packageRequests.length;
    const submitted = ledger.submittedSynchronizers.length;
    await assert.rejects(
      verifyReviewerPack(pack, {
        ledgerApiUrl: 'http://ledger.invalid',
        auth: () => ({}),
        verifier: VERIFIER,
        fetch: ledger.fetch,
      }),
      /the items span 2 synchronizers \(sync::fixture, other::fixture\)/
    );
    assert.equal(ledger.packageRequests.length, asked, 'nothing was asked');
    assert.equal(ledger.submittedSynchronizers.length, submitted, 'nothing was submitted');
  });

  it('refuses an answer for another synchronizer than the one asked for, before submitting anything', async () => {
    const { ledger, options } = setup();
    const report = await runEvidence(options);
    ledger.answeredSynchronizerId = 'other::fixture';
    const submitted = ledger.submittedSynchronizers.length;
    await assert.rejects(
      verifyReviewerPack(report.reviewerPack, {
        ledgerApiUrl: 'http://ledger.invalid',
        auth: () => ({}),
        verifier: VERIFIER,
        fetch: ledger.fetch,
      }),
      (error) => {
        assert.ok(error instanceof PackageResolutionError);
        assert.deepEqual(error.problems, [
          'the participant answered for synchronizer other::fixture, not sync::fixture, the one asked for',
        ]);
        return true;
      }
    );
    assert.equal(ledger.submittedSynchronizers.length, submitted, 'nothing was submitted');
  });

  it('refuses a preferred-packages answer with no synchronizerId, before submitting anything', async () => {
    const { ledger, options } = setup();
    const report = await runEvidence(options);
    ledger.answeredSynchronizerId = null;
    const submitted = ledger.submittedSynchronizers.length;
    await assert.rejects(
      verifyReviewerPack(report.reviewerPack, {
        ledgerApiUrl: 'http://ledger.invalid',
        auth: () => ({}),
        verifier: VERIFIER,
        fetch: ledger.fetch,
      }),
      (error) => {
        assert.ok(error instanceof LedgerApiError);
        assert.match(error.message, /no synchronizerId/);
        return true;
      }
    );
    assert.equal(ledger.submittedSynchronizers.length, submitted, 'nothing was submitted');
  });

  it('refuses an empty pack with the message parseReviewerPack uses', async () => {
    const { ledger, options } = setup();
    const report = await runEvidence(options);
    const asked = ledger.packageRequests.length;
    await assert.rejects(
      verifyReviewerPack(
        { ...report.reviewerPack, items: [] },
        { ledgerApiUrl: 'http://ledger.invalid', auth: () => ({}), verifier: VERIFIER, fetch: ledger.fetch }
      ),
      /reviewer pack: items is empty/
    );
    assert.equal(ledger.packageRequests.length, asked, 'nothing was asked');
  });

  it('fails an item of another package or template without submitting it, unless its package is accepted', async () => {
    const { ledger, options } = setup();
    const report = await runEvidence(options);
    const [transferable, soulbound] = report.reviewerPack.items;
    const pack = {
      ...report.reviewerPack,
      items: [
        { ...transferable!, templateId: transferable!.templateId.replace(PACKAGE_ID, OLD_PACKAGE_ID) },
        { ...soulbound!, templateId: `${PACKAGE_ID}:Some.Other:NftHolding` },
      ],
    };
    const before = ledger.submittedPreferences.length;
    const verify = (acceptedPackageIds?: string[]) =>
      verifyReviewerPack(pack, {
        ledgerApiUrl: 'http://ledger.invalid',
        auth: () => ({}),
        verifier: VERIFIER,
        fetch: ledger.fetch,
        ...(acceptedPackageIds !== undefined && { acceptedPackageIds }),
      });
    const strict = await verify();
    assert.equal(strict.passed, false);
    assert.match(strict.items[0]?.problems[0] ?? '', /^template: .* is not Nft\.Profile\.Reference:NftHolding/);
    assert.match(strict.items[1]?.problems[0] ?? '', /^template: /);
    assert.equal(ledger.submittedPreferences.length, before, 'nothing was submitted');

    const accepting = await verify([OLD_PACKAGE_ID]);
    assert.equal(
      accepting.items[0]?.problems.some((problem) => problem.startsWith('template:')),
      false
    );
    assert.match(accepting.items[1]?.problems[0] ?? '', /^template: /);
  });

  it('submits nothing when one item of the pack is of an unexpected package, even after a valid one', async () => {
    const { ledger, options } = setup();
    const report = await runEvidence(options);
    const [transferable, soulbound] = report.reviewerPack.items;
    const submitted = ledger.submittedPreferences.length;
    const verification = await verifyReviewerPack(
      {
        ...report.reviewerPack,
        items: [
          transferable!,
          { ...soulbound!, templateId: soulbound!.templateId.replace(PACKAGE_ID, OLD_PACKAGE_ID) },
        ],
      },
      { ledgerApiUrl: 'http://ledger.invalid', auth: () => ({}), verifier: VERIFIER, fetch: ledger.fetch }
    );
    assert.equal(verification.passed, false);
    assert.equal(submissionsSince(ledger, submitted), 0, 'nothing was submitted');
    assert.deepEqual(
      verification.items.map((item) => [item.passed, item.submission]),
      [
        [false, 'not submitted'],
        [false, 'not submitted'],
      ]
    );
    assert.deepEqual(verification.items[0]?.problems, [
      'not verified: item 1 of the pack was refused before submission',
    ]);
    assert.match(verification.items[1]?.problems[0] ?? '', /^template: /);
  });

  it("asks for the packages for the verifier and each item's signatories, not the owner of a revocable item", async () => {
    // The soulbound item is revocable, so its owner (ALICE) is only an observer of Nft_PublicFetch and is not asked
    // for; the transferable item is not, so its owner (BOB) signs it and confirms the fetch.
    const { ledger, options } = setup();
    const report = await runEvidence(options);
    const before = ledger.packageRequests.length;
    await verifyReviewerPack(report.reviewerPack, {
      ledgerApiUrl: 'http://ledger.invalid',
      auth: () => ({}),
      verifier: VERIFIER,
      fetch: ledger.fetch,
    });
    const parties = [VERIFIER, ADMIN, OPERATOR, BOB];
    assert.deepEqual(ledger.packageRequests[before], [
      { packageName: REFERENCE_PACKAGE_NAME, parties },
      { packageName: NFT_INTERFACE_PACKAGE_NAME, parties },
    ]);
  });

  it('asks for every signatory the items claim, whatever the required signatories', async () => {
    const { ledger, options } = setup();
    const report = await runEvidence(options);
    const before = ledger.packageRequests.length;
    const verification = await verifyReviewerPack(report.reviewerPack, {
      ledgerApiUrl: 'http://ledger.invalid',
      auth: () => ({}),
      verifier: VERIFIER,
      requiredSignatories: [],
      expectedAdmin: ADMIN,
      fetch: ledger.fetch,
    });
    assert.equal(verification.passed, true);
    const asked: Party[] = (ledger.packageRequests[before] ?? []).flatMap((requirement) => requirement.parties);
    assert.ok(asked.includes(OPERATOR), 'the operator confirms the fetch, so its vetting counts');
  });

  it('refuses a verifier participant that would run another version of the Nft interface package', async () => {
    const { ledger, options } = setup();
    const report = await runEvidence(options);
    ledger.vetted = ledger.vetted.map((reference) =>
      reference.packageName === NFT_INTERFACE_PACKAGE_NAME ? { ...reference, packageVersion: '0.0.2' } : reference
    );
    const submitted = ledger.submittedSynchronizers.length;
    await assert.rejects(
      verifyReviewerPack(report.reviewerPack, {
        ledgerApiUrl: 'http://ledger.invalid',
        auth: () => ({}),
        verifier: VERIFIER,
        fetch: ledger.fetch,
      }),
      (error) => {
        assert.ok(error instanceof PackageResolutionError);
        assert.match(error.message, /would run v0\.0\.2 .*, not v0\.0\.1, the only version this code works with/);
        assert.match(error.message, /NftProfileReference-v01 implements the Nft interface of exactly v0\.0\.1/);
        return true;
      }
    );
    assert.equal(ledger.submittedSynchronizers.length, submitted, 'nothing was submitted');
  });

  it('refuses a verifier participant that runs an older reference package', async () => {
    const { ledger, options } = setup();
    const report = await runEvidence(options);
    ledger.vetted = ledger.vetted.map((reference) =>
      reference.packageName === REFERENCE_PACKAGE_NAME ? { ...reference, packageVersion: '0.0.2' } : reference
    );
    await assert.rejects(
      verifyReviewerPack(report.reviewerPack, {
        ledgerApiUrl: 'http://ledger.invalid',
        auth: () => ({}),
        verifier: VERIFIER,
        fetch: ledger.fetch,
      }),
      PackageResolutionError
    );
  });
});

const NEW_PACKAGE_ID = 'b'.repeat(64);

describe('runEvidence pinned to a plan', () => {
  it("runs on the plan's package and synchronizer when the participant still answers them", async () => {
    const { ledger, options } = setup();
    const plan = await planEvidence(options);
    const report = await runEvidence({
      ...options,
      packages: plan.packages!,
      synchronizerId: plan.synchronizerId!,
    });
    assert.deepEqual(report.packages, plan.packages);
    assert.equal(report.synchronizerId, plan.synchronizerId);
    assert.deepEqual(ledger.packageRequestSynchronizers, [undefined, SYNCHRONIZER_ID]);
  });

  it('refuses, before writing anything, a participant that would now run another package', async () => {
    const { ledger, options } = setup();
    const plan = await planEvidence(options);
    ledger.vetted = ledger.vetted.map((reference) =>
      reference.packageName === REFERENCE_PACKAGE_NAME
        ? { ...reference, packageId: NEW_PACKAGE_ID, packageVersion: '0.1.1' }
        : reference
    );
    await assert.rejects(
      runEvidence({ ...options, packages: plan.packages!, synchronizerId: plan.synchronizerId! }),
      (error) => {
        assert.ok(error instanceof PackageResolutionError);
        assert.deepEqual(error.problems, [
          `${REFERENCE_PACKAGE_NAME}: the participant would now run v0.1.1 (${NEW_PACKAGE_ID}), not v0.1.0 ` +
            `(${PACKAGE_ID}), the package the run is pinned to`,
        ]);
        return true;
      }
    );
    assert.deepEqual(ledger.submittedPreferences, [], 'nothing was submitted');
    assert.deepEqual(ledger.contracts, []);
  });

  it('refuses, before writing anything, another build of an interface package at the same version', async () => {
    const { ledger, options } = setup();
    const { reviewerPack } = await runEvidence(options);
    const submitted = ledger.submittedPreferences.length;
    ledger.vetted = ledger.vetted.map((reference) =>
      reference.packageName === REFERENCE_PACKAGE_NAME ? reference : { ...reference, packageId: NEW_PACKAGE_ID }
    );
    const isAnotherBuild = (packageId: string) => (error: unknown) => {
      assert.ok(error instanceof PackageResolutionError);
      assert.equal(error.problems.length, 1);
      assert.match(error.problems[0] ?? '', new RegExp(`${NEW_PACKAGE_ID}\\), another build of .* than ${packageId}`));
      return true;
    };
    assert.equal((await planEvidence(options)).ready, false);
    await assert.rejects(runEvidence(options), isAnotherBuild(TRANSFER_INSTRUCTION_V2_PACKAGE_ID));
    await assert.rejects(
      verifyReviewerPack(reviewerPack, {
        ledgerApiUrl: 'http://ledger.invalid',
        auth: () => ({}),
        verifier: VERIFIER,
        fetch: ledger.fetch,
      }),
      isAnotherBuild(NFT_INTERFACE_PACKAGE_ID)
    );
    assert.equal(ledger.submittedPreferences.length, submitted, 'nothing more was submitted');
  });

  it('refuses, before writing anything, another build of the reference package than the pinned one', async () => {
    const { ledger, options } = setup();
    const plan = await planEvidence(options);
    ledger.vetted = ledger.vetted.map((reference) =>
      reference.packageName === REFERENCE_PACKAGE_NAME ? { ...reference, packageId: NEW_PACKAGE_ID } : reference
    );
    await assert.rejects(
      runEvidence({ ...options, packages: plan.packages!, synchronizerId: plan.synchronizerId! }),
      (error) => {
        assert.ok(error instanceof PackageResolutionError);
        assert.deepEqual(error.problems, [
          `${REFERENCE_PACKAGE_NAME}: the participant would now run v0.1.0 (${NEW_PACKAGE_ID}), ` +
            `not v0.1.0 (${PACKAGE_ID}), the package the run is pinned to`,
        ]);
        return true;
      }
    );
    assert.deepEqual(ledger.submittedPreferences, [], 'nothing was submitted');
    assert.deepEqual(ledger.contracts, []);
  });

  it('refuses, before writing anything, a pin that names only some of the packages, or one the run does not use', async () => {
    const { ledger, options } = setup();
    const plan = await planEvidence(options);
    const [reference, transferInstruction] = plan.packages!;
    const unused = { packageId: NEW_PACKAGE_ID, packageName: 'unused-package', packageVersion: '1.0.0' };
    const cases = [
      { packages: [reference!], problem: /transfer-instruction-v2: the run is pinned to a list .* does not name it/ },
      { packages: [], problem: /NftProfileReference-v01: the run is pinned to a list .* does not name it/ },
      { packages: [reference!, transferInstruction!, unused], problem: /unused-package: .* but does not use it/ },
    ];
    for (const { packages, problem } of cases) {
      await assert.rejects(runEvidence({ ...options, packages }), problem);
    }
    assert.deepEqual(ledger.submittedPreferences, [], 'nothing was submitted');
  });

  it('refuses, before writing anything, an answer for another synchronizer than the pinned one', async () => {
    const { ledger, options } = setup();
    const plan = await planEvidence(options);
    ledger.answeredSynchronizerId = OTHER_SYNCHRONIZER_ID;
    await assert.rejects(
      runEvidence({ ...options, packages: plan.packages!, synchronizerId: plan.synchronizerId! }),
      (error) => {
        assert.ok(error instanceof PackageResolutionError);
        assert.match(error.message, /answered for synchronizer other::fixture, not sync::fixture/);
        return true;
      }
    );
    assert.deepEqual(ledger.packageRequestSynchronizers.at(-1), SYNCHRONIZER_ID);
    assert.deepEqual(ledger.submittedPreferences, [], 'nothing was submitted');
    assert.deepEqual(ledger.contracts, []);
  });
});

describe("the rules' synchronizer", () => {
  /** A ledger after one run, with the rules reassigned to the other synchronizer, to which it is also connected. */
  async function rulesElsewhere() {
    const { ledger, options } = setup();
    await runEvidence(options);
    const rules = ledger.contracts.find((c) => c.templateId.endsWith(':NftRules'));
    assert.ok(rules !== undefined);
    ledger.synchronizerOf.set(rules.contractId, OTHER_SYNCHRONIZER_ID);
    ledger.connectedSynchronizers = [SYNCHRONIZER_ID, OTHER_SYNCHRONIZER_ID];
    return { ledger, options, rules };
  }

  it("plans and runs on the rules' synchronizer, not the one the participant would pick", async () => {
    const { ledger, options, rules } = await rulesElsewhere();
    const asked = ledger.packageRequestSynchronizers.length;
    const plan = await planEvidence(options);
    assert.equal(plan.ready, true);
    assert.deepEqual(plan.rules, {
      contractId: rules.contractId,
      packageId: PACKAGE_ID,
      synchronizerId: OTHER_SYNCHRONIZER_ID,
    });
    assert.equal(plan.synchronizerId, OTHER_SYNCHRONIZER_ID);
    const submitted = ledger.submittedSynchronizers.length;
    const report = await runEvidence(options);
    assert.deepEqual(ledger.packageRequestSynchronizers.slice(asked), [OTHER_SYNCHRONIZER_ID, OTHER_SYNCHRONIZER_ID]);
    assert.equal(report.synchronizerId, OTHER_SYNCHRONIZER_ID);
    assert.ok(ledger.submittedSynchronizers.length > submitted);
    for (const synchronizerId of ledger.submittedSynchronizers.slice(submitted)) {
      assert.equal(synchronizerId, OTHER_SYNCHRONIZER_ID);
    }
  });

  it('refuses rules on another synchronizer than the pinned one, before writing anything', async () => {
    const { ledger, options, rules } = await rulesElsewhere();
    const submitted = ledger.submittedSynchronizers.length;
    const asked = ledger.packageRequests.length;
    await assert.rejects(
      runEvidence({ ...options, synchronizerId: SYNCHRONIZER_ID }),
      new RegExp(`the rules ${rules.contractId} are on synchronizer other::fixture, not sync::fixture`)
    );
    assert.equal(ledger.submittedSynchronizers.length, submitted, 'nothing was submitted');
    assert.equal(ledger.packageRequests.length, asked, 'nothing was asked');
  });

  it('reports rules on a synchronizer the participant is not connected to as a problem', async () => {
    const { ledger, options } = await rulesElsewhere();
    ledger.connectedSynchronizers = [SYNCHRONIZER_ID];
    const plan = await planEvidence(options);
    assert.equal(plan.ready, false);
    assert.equal(plan.synchronizerId, null);
    assert.equal(plan.rules?.synchronizerId, OTHER_SYNCHRONIZER_ID);
    assert.match(plan.problems[0] ?? '', /found no vetted version .*not connected to other::fixture/);
  });
});

describe('preferred-packages answers', () => {
  it('counts only an HTTP 400 as the participant refusing a version, in the plan as a problem', async () => {
    const { ledger, options } = setup();
    ledger.preferredPackagesStatus = 400;
    const plan = await planEvidence(options);
    assert.equal(plan.ready, false);
    assert.match(plan.problems[0] ?? '', /found no vetted version for the parties: .*HTTP 400/);
  });

  for (const status of [401, 403, 404, 408, 409, 429, 500, 503]) {
    it(`throws an HTTP ${status} as a failure to ask, from the plan, the run and the verifier`, async () => {
      const { ledger, options } = setup();
      const report = await runEvidence(options);
      ledger.preferredPackagesStatus = status;
      const isFailureToAsk = (error: unknown) => {
        assert.ok(error instanceof LedgerApiError);
        assert.ok(!(error instanceof PackageResolutionError));
        assert.equal(error.status, status);
        return true;
      };
      await assert.rejects(planEvidence(options), isFailureToAsk);
      await assert.rejects(runEvidence(options), isFailureToAsk);
      await assert.rejects(
        verifyReviewerPack(report.reviewerPack, {
          ledgerApiUrl: 'http://ledger.invalid',
          auth: () => ({}),
          verifier: VERIFIER,
          fetch: ledger.fetch,
        }),
        isFailureToAsk
      );
    });
  }

  it('matches the references by package name, in whatever order the participant answers', async () => {
    const { ledger, options } = setup();
    const report = await runEvidence(options);
    ledger.reverseReferences = true;
    const verification = await verifyReviewerPack(report.reviewerPack, {
      ledgerApiUrl: 'http://ledger.invalid',
      auth: () => ({}),
      verifier: VERIFIER,
      fetch: ledger.fetch,
    });
    assert.equal(verification.passed, true);
    assert.deepEqual(
      verification.packages.map((reference) => reference.packageId),
      [PACKAGE_ID, NFT_INTERFACE_PACKAGE_ID]
    );
  });

  it('throws a malformed answer as it is, not as a plan problem', async () => {
    for (const [references, message] of [
      [{ packageId: PACKAGE_ID }, /no packageReferences/],
      [[{ packageName: REFERENCE_PACKAGE_NAME, packageVersion: '0.1.0' }], /a package reference is incomplete/],
      [[null], /a package reference is incomplete/],
      [
        [{ packageId: '', packageName: REFERENCE_PACKAGE_NAME, packageVersion: '0.1.0' }],
        /a package reference is incomplete/,
      ],
    ] as const) {
      const { ledger, options } = setup();
      ledger.malformedReferences = references;
      await assert.rejects(planEvidence(options), (error) => {
        assert.ok(error instanceof LedgerApiError);
        assert.match(error.message, message);
        return true;
      });
      await assert.rejects(runEvidence(options), LedgerApiError);
      assert.deepEqual(ledger.submittedPreferences, [], 'nothing was submitted');
    }
  });

  it('reports a version that is not a Daml package version as a plan problem', async () => {
    const { ledger, options } = setup();
    vetReference(ledger, {
      packageId: NEW_PACKAGE_ID,
      packageName: REFERENCE_PACKAGE_NAME,
      packageVersion: '0.0.3-snapshot',
    });
    const plan = await planEvidence(options);
    assert.equal(plan.ready, false);
    assert.deepEqual(plan.problems, [`${REFERENCE_PACKAGE_NAME}: not a Daml package version: "0.0.3-snapshot"`]);
    await assert.rejects(runEvidence(options), PackageResolutionError);
    assert.deepEqual(ledger.contracts, []);
  });
});

/** Runs the command line with only `env` (and `PATH`) against a simulated ledger served over HTTP. */
async function runCli(ledger: SimulatedLedger, args: string[], env: Record<string, string> = {}) {
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const body = Buffer.concat(chunks).toString('utf8');
    const answer = await ledger.fetch(`http://ledger.invalid${request.url}`, {
      method: request.method ?? 'GET',
      ...(body !== '' && { body }),
    });
    response.writeHead(answer.status, { 'content-type': 'application/json' });
    response.end(await answer.text());
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const { port } = server.address() as AddressInfo;
    const child = spawn(process.execPath, [new URL('../src/evidence/cli.ts', import.meta.url).pathname, ...args], {
      env: {
        PATH: process.env.PATH ?? '',
        LEDGER_API_URL: `http://127.0.0.1:${port}`,
        EVIDENCE_ADMIN_PARTY: ADMIN,
        EVIDENCE_OPERATOR_PARTY: OPERATOR,
        EVIDENCE_HOLDER_A_PARTY: ALICE,
        EVIDENCE_HOLDER_B_PARTY: BOB,
        ...env,
      },
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => (stdout += String(chunk)));
    child.stderr.on('data', (chunk) => (stderr += String(chunk)));
    const code = await new Promise<number | null>((resolve) => child.on('close', resolve));
    return { code, stdout, stderr };
  } finally {
    server.close();
  }
}

describe('the plan command', () => {
  it('prints a ready plan and exits with 0', async () => {
    const ledger = new SimulatedLedger();
    const { code, stdout, stderr } = await runCli(ledger, ['plan']);
    assert.equal(code, 0, stderr);
    const plan = JSON.parse(stdout) as { format: string; ready: boolean; synchronizerId: string };
    assert.equal(plan.format, EVIDENCE_PLAN_FORMAT);
    assert.equal(plan.ready, true);
    assert.equal(plan.synchronizerId, SYNCHRONIZER_ID);
    assert.equal(stderr, '');
    assert.deepEqual(ledger.submittedPreferences, [], 'nothing was submitted');
  });

  it('prints a plan that is not ready, each problem on stderr, and exits with 1', async () => {
    const ledger = new SimulatedLedger();
    vetReference(ledger, { packageId: OLD_PACKAGE_ID, packageName: REFERENCE_PACKAGE_NAME, packageVersion: '0.0.1' });
    const { code, stdout, stderr } = await runCli(ledger, ['plan']);
    assert.equal(code, 1);
    assert.equal((JSON.parse(stdout) as { ready: boolean }).ready, false);
    assert.match(stderr, /^not ready: NftProfileReference-v01: the participant would run v0\.0\.1/m);
  });

  it('refuses an unexpected argument before asking the ledger anything', async () => {
    const ledger = new SimulatedLedger();
    const { code, stdout, stderr } = await runCli(ledger, ['plan', '--out', 'x']);
    assert.equal(code, 1);
    assert.equal(stdout, '');
    assert.match(stderr, /plan: unexpected argument --out/);
    assert.deepEqual(ledger.packageRequests, []);
  });
});
