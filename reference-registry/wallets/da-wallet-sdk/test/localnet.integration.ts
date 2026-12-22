// SPDX-License-Identifier: Apache-2.0

/**
 * LocalNet: Digital Asset's `@canton-network/wallet-sdk` (pinned 1.7.0) drives the three Milestone 1 steps against the
 * NFT Profile reference registry, through `src/holder.ts` and nothing else on the holder side:
 *
 * 1. A holder accepts a mint offer (`token.v2.transfer.pending` and `token.v2.transfer.accept`; and, for comparison,
 *    `token.v1.transfer.accept` on a second offer);
 * 2. A transferable item moves with a V2 transfer: the sender creates it (`token.v2.transfer.create` against a registry
 *    that lists the collection, and the lower-level `TokenStandardService.v2.transfer.createTransfer` against a
 *    private-by-default registry) and the receiver accepts it (`token.v2.transfer.accept`);
 * 3. A soulbound item's transfer is refused: the registry's transfer factory refuses it through both SDK paths, and the
 *    ledger refuses it when the wallet deliberately bypasses the registry by passing another item's factory and context
 *    as `createTransfer`'s `prefetched` argument.
 *
 * Each holder is its own ledger user on the holder participant (`FAIRMINT_TEST_HOLDER_LEDGER_API_URL`, default
 * LocalNet's app-user participant `http://localhost:2975`) with `actAs` its one party only. The registry admin and
 * operator are on the admin participant (`FAIRMINT_TEST_LEDGER_API_URL`, default `http://localhost:3975`), where the
 * registry servers read the ledger; the wallets reach the registry only over its HTTP URL. Two registry servers run on
 * the same admin: one private by default (no listed collection) and one that lists the test collections.
 *
 * Runs against a running LocalNet in shared-secret mode (`npm run localnet:start` at the repository root) after `npm
 * run build` (or with `FAIRMINT_TEST_DAR` naming a built NftProfileReference-v01 DAR), and skips when a Ledger JSON API
 * does not answer or the DAR is not built. With `DA_WALLET_SDK_REPORT_OUT` set to a file path, it writes what each step
 * did (update ids, interfaces, choices, disclosed templates, refusals) there.
 */

import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';

import { NFT_ID_NAMESPACE, NFT_NAME_KEY, templateRef } from '../../../src/daml.ts';
import { JsonApiLedger } from '../../../src/ledger.ts';
import { Registry } from '../../../src/registry.ts';
import { createRegistryServer } from '../../../src/server.ts';
import { DaWalletSdkHolder, WALLET, describeError } from '../src/holder.ts';

const trimmed = (url: string) => url.replace(/\/+$/, '');
const ADMIN_LEDGER_URL = trimmed(process.env.FAIRMINT_TEST_LEDGER_API_URL ?? 'http://localhost:3975');
const HOLDER_LEDGER_URL = trimmed(process.env.FAIRMINT_TEST_HOLDER_LEDGER_API_URL ?? 'http://localhost:2975');
const ADMIN_USER_ID = process.env.FAIRMINT_TEST_USER_ID ?? 'ledger-api-user';
const HOLDER_ADMIN_USER_ID = process.env.FAIRMINT_TEST_HOLDER_USER_ID ?? ADMIN_USER_ID;
const SHARED_SECRET = process.env.FAIRMINT_TEST_SHARED_SECRET ?? 'unsafe';
const REPO_ROOT = join(import.meta.dirname, '..', '..', '..', '..');
/** The version `npm run build` builds, read from the package's own daml.yaml so the default follows a bump. */
function referencePackageVersion(): string {
  const yaml = readFileSync(join(REPO_ROOT, 'NftProfileReference', 'daml.yaml'), 'utf8');
  const version = /^version:\s*([0-9.]+)\s*$/m.exec(yaml)?.[1];
  if (!version) throw new Error('NftProfileReference/daml.yaml names no version');
  return version;
}
const DAR =
  process.env.FAIRMINT_TEST_DAR ??
  join(
    REPO_ROOT,
    'generated',
    'build',
    'NftProfileReference-v01',
    '.daml',
    'dist',
    `NftProfileReference-v01-${referencePackageVersion()}.dar`
  );
const DAY = 86_400_000;
const SOULBOUND_REFUSAL = 'soulbound item cannot be transferred';

function sharedSecretJwt(userId: string): string {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const unsigned = `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({ sub: userId, aud: 'https://canton.network.global' })}`;
  return `${unsigned}.${createHmac('sha256', SHARED_SECRET).update(unsigned).digest('base64url')}`;
}

/** The test harness's admin access to a participant: uploads, parties, users and the registry's own commands. */
class Admin {
  readonly url: string;
  readonly userId: string;
  readonly token: string;

  constructor(url: string, userId: string) {
    this.url = url;
    this.userId = userId;
    this.token = sharedSecretJwt(userId);
  }

  async call(method: string, path: string, body?: unknown, contentType = 'application/json'): Promise<any> {
    const response = await fetch(`${this.url}${path}`, {
      method,
      headers: { authorization: `Bearer ${this.token}`, ...(body !== undefined && { 'content-type': contentType }) },
      ...(body !== undefined && {
        body: contentType === 'application/json' ? JSON.stringify(body) : (body as Buffer),
      }),
      signal: AbortSignal.timeout(60_000),
    });
    const text = await response.text();
    if (!response.ok) throw new Error(`${method} ${path}: HTTP ${response.status} ${text.slice(0, 1000)}`);
    return text === '' ? undefined : JSON.parse(text);
  }

  async submit(actAs: string[], commands: unknown[]): Promise<any> {
    return this.call('POST', '/v2/commands/submit-and-wait-for-transaction', {
      commands: { commands, commandId: randomUUID(), userId: this.userId, actAs, readAs: [] },
    });
  }

  async allocateParty(hint: string): Promise<string> {
    const result = await this.call('POST', '/v2/parties', {
      partyIdHint: `${hint}-${randomUUID().slice(0, 8)}`,
      identityProviderId: '',
    });
    return result.partyDetails.party as string;
  }

  async grantActAs(party: string): Promise<void> {
    await this.call('POST', `/v2/users/${encodeURIComponent(this.userId)}/rights`, {
      userId: this.userId,
      identityProviderId: '',
      rights: [{ kind: { CanActAs: { value: { party } } } }],
    });
  }

  /** A new ledger user that can act as this one party and nothing else, and its token. */
  async walletUser(party: string): Promise<string> {
    const userId = `nft-da-wallet-${randomUUID().slice(0, 8)}`;
    await this.call('POST', '/v2/users', {
      user: {
        id: userId,
        primaryParty: party,
        isDeactivated: false,
        identityProviderId: '',
        metadata: { resourceVersion: '', annotations: {} },
      },
      rights: [{ kind: { CanActAs: { value: { party } } } }],
    });
    return sharedSecretJwt(userId);
  }
}

const ADMIN = new Admin(ADMIN_LEDGER_URL, ADMIN_USER_ID);
const HOLDER_PARTICIPANT = new Admin(HOLDER_LEDGER_URL, HOLDER_ADMIN_USER_ID);

async function skipReason(): Promise<string | undefined> {
  if (!existsSync(DAR)) return `the DAR is not built (${DAR}); run npm run build at the repository root`;
  for (const url of new Set([ADMIN_LEDGER_URL, HOLDER_LEDGER_URL])) {
    try {
      const response = await fetch(`${url}/v2/version`, { signal: AbortSignal.timeout(2_000) });
      if (!response.ok) return `the Ledger JSON API at ${url} answered HTTP ${response.status}`;
    } catch {
      return `no Ledger JSON API at ${url}; start LocalNet with npm run localnet:start`;
    }
  }
  return undefined;
}

/** Retries while the other participant, or the registry's, has not seen a change yet. */
async function eventually<T>(action: () => Promise<T>, timeoutMs = 60_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      return await action();
    } catch (error) {
      if (Date.now() > deadline) throw error;
      await new Promise((resolve) => setTimeout(resolve, 2_000));
    }
  }
}

/** The error a call fails with, or a failure when it succeeds. */
async function refusal(action: () => Promise<unknown>): Promise<string> {
  try {
    await action();
  } catch (error) {
    return describeError(error);
  }
  assert.fail('expected a refusal');
}

const account = (party: string) => ({ owner: party, provider: null, id: '' });

function log(line: string): void {
  process.stdout.write(`[da-wallet-sdk] ${line}\n`);
}

describe(`LocalNet: ${WALLET.name}@${WALLET.version} drives the reference registry as a holder wallet`, async () => {
  const reason = await skipReason();
  const skip = reason ?? false;

  let admin = '';
  let rulesCid = '';
  const servers: ReturnType<typeof createRegistryServer>[] = [];
  let privateUrl = '';
  let listedUrl = '';
  /** Holder A and B against the private registry, and holder A against the listing one. */
  let alice: DaWalletSdkHolder;
  let aliceListed: DaWalletSdkHolder;
  let bob: DaWalletSdkHolder;
  const report: Record<string, unknown> = { wallet: WALLET, steps: {} };
  const steps = report.steps as Record<string, unknown>;

  async function offerMint(receiver: string, collectionId: string, mode: 'NftMode_Soulbound' | 'NftMode_Transferable') {
    const instrumentId = `${NFT_ID_NAMESPACE}${collectionId}/${randomUUID()}`;
    const now = Date.now();
    const created = await eventually(() =>
      ADMIN.submit(
        [admin],
        [
          {
            ExerciseCommand: {
              templateId: templateRef('NftRules'),
              contractId: rulesCid,
              choice: 'NftRules_OfferMint',
              choiceArgument: {
                receiver: account(receiver),
                item: {
                  instrumentId: { admin, id: instrumentId },
                  meta: { values: { [NFT_NAME_KEY]: `DA wallet SDK ${collectionId}` } },
                  nft: {
                    mode,
                    uniqueness: 'NftUniqueness_Policy',
                    revocable: mode === 'NftMode_Soulbound' ? true : null,
                    supersedes: null,
                  },
                },
                collectionCid: null,
                requestedAt: new Date(now - 60_000).toISOString(),
                executeBefore: new Date(now + DAY).toISOString(),
                reason: 'da-wallet-sdk integration',
              },
            },
          },
        ]
      )
    );
    return { instrumentId, offerUpdateId: created.transaction.updateId as string };
  }

  /** Waits for the holder's SDK to list exactly one pending V2 instruction of the item; returns its contract id. */
  async function pendingOf(holder: DaWalletSdkHolder, instrumentId: string): Promise<string> {
    return eventually(async () => {
      const found = await holder.pendingOf(instrumentId);
      assert.equal(found.length, 1, `one pending instruction for the item, found ${found.length}`);
      return (found[0] as { contractId: string }).contractId;
    });
  }

  /** A mint offer the holder accepts through `token.v2.transfer.accept`. */
  async function minted(
    holder: DaWalletSdkHolder,
    collectionId: string,
    mode: 'NftMode_Soulbound' | 'NftMode_Transferable'
  ) {
    const offer = await offerMint(holder.party, collectionId, mode);
    const offerCid = await pendingOf(holder, offer.instrumentId);
    // The registry reads the admin's participant, which may see the offer a moment after the holder's does.
    const accepted = await eventually(() => holder.accept(offerCid));
    return { ...offer, accepted };
  }

  before(async () => {
    if (reason !== undefined) return;
    const dar = readFileSync(DAR);
    for (const participant of new Set([ADMIN, HOLDER_PARTICIPANT])) {
      await participant.call('POST', '/v2/packages', dar, 'application/octet-stream');
    }
    admin = await ADMIN.allocateParty('nft-registry');
    const operator = await ADMIN.allocateParty('nft-operator');
    for (const party of [admin, operator]) await ADMIN.grantActAs(party);
    const aliceParty = await HOLDER_PARTICIPANT.allocateParty('nft-holder-a');
    const bobParty = await HOLDER_PARTICIPANT.allocateParty('nft-holder-b');

    const created = await ADMIN.submit(
      [admin, operator],
      [
        {
          CreateCommand: {
            templateId: templateRef('NftRules'),
            createArguments: {
              admin,
              operators: [operator],
              burnsAccepted: false,
              collections: [
                ['badges', 'NftUniqueness_Policy'],
                ['posters', 'NftUniqueness_Policy'],
              ],
            },
          },
        },
      ]
    );
    rulesCid = (created.transaction.events as any[]).find((event) => event.CreatedEvent).CreatedEvent.contractId;

    const serve = async (listedCollections: string[]) => {
      const server = createRegistryServer(
        new Registry({
          ledger: new JsonApiLedger({ url: ADMIN_LEDGER_URL, adminParty: admin, token: ADMIN.token }),
          adminParty: admin,
          operators: [operator],
          listedCollections,
        })
      );
      servers.push(server);
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    };
    privateUrl = await serve([]);
    listedUrl = await serve(['badges', 'posters']);

    const aliceToken = await HOLDER_PARTICIPANT.walletUser(aliceParty);
    const bobToken = await HOLDER_PARTICIPANT.walletUser(bobParty);
    const holder = (party: string, token: string, registryUrl: string) =>
      DaWalletSdkHolder.connect({ ledgerApiUrl: HOLDER_LEDGER_URL, token, party, registryUrl, log });
    alice = await holder(aliceParty, aliceToken, privateUrl);
    aliceListed = await holder(aliceParty, aliceToken, listedUrl);
    bob = await holder(bobParty, bobToken, privateUrl);
    log(`holders on ${HOLDER_LEDGER_URL}, registry admin on ${ADMIN_LEDGER_URL}`);
  });

  after(async () => {
    for (const server of servers) await new Promise<void>((resolve) => server.close(() => resolve()));
    const out = process.env.DA_WALLET_SDK_REPORT_OUT;
    if (out !== undefined && out !== '') writeFileSync(out, `${JSON.stringify(report, null, 2)}\n`);
  });

  it('step 1: a holder accepts a mint offer with token.v2.transfer.accept', { skip }, async () => {
    const offer = await offerMint(alice.party, 'badges', 'NftMode_Soulbound');
    const offerCid = await pendingOf(alice, offer.instrumentId);
    const pendingView = (await alice.pendingOf(offer.instrumentId))[0]?.view as {
      transfer: { sender: { owner: string; id: string } };
    };
    const accepted = await eventually(() => alice.accept(offerCid));
    const held = await alice.holdingsOf(offer.instrumentId);
    assert.equal(held.length, 1, 'the item is held after the accept');
    assert.equal(
      accepted.interfaceId,
      '#splice-api-token-transfer-instruction-v2:Splice.Api.Token.TransferInstructionV2:TransferInstruction'
    );
    assert.equal(accepted.choice, 'TransferInstruction_Accept');
    steps.mintOfferAcceptV2 = {
      offerUpdateId: offer.offerUpdateId,
      acceptUpdateId: accepted.updateId,
      interfaceId: accepted.interfaceId,
      choice: accepted.choice,
      disclosed: accepted.disclosed,
      offerSenderAccountId: pendingView.transfer.sender.id,
      offerSenderIsAdmin: pendingView.transfer.sender.owner === admin,
    };
    log(`step 1 (V2 accept): offer ${offer.offerUpdateId}, accept ${accepted.updateId} via ${accepted.interfaceId}`);
  });

  it(
    'step 1 (comparison): a CIP-0056 wallet accepts a mint offer with token.v1.transfer.accept',
    { skip },
    async () => {
      const offer = await offerMint(alice.party, 'badges', 'NftMode_Soulbound');
      const offerCid = await eventually(async () => {
        const found = await alice.pendingV1Of(offer.instrumentId);
        assert.equal(found.length, 1, 'one pending V1 instruction for the item');
        return found[0] as string;
      });
      const accepted = await eventually(() => alice.acceptV1(offerCid));
      assert.equal((await alice.holdingsOf(offer.instrumentId)).length, 1);
      steps.mintOfferAcceptV1 = {
        offerUpdateId: offer.offerUpdateId,
        acceptUpdateId: accepted.updateId,
        interfaceId: accepted.interfaceId,
        choice: accepted.choice,
        disclosed: accepted.disclosed,
      };
      log(`step 1 (V1 accept): accept ${accepted.updateId} via ${accepted.interfaceId}`);
    }
  );

  it(
    'step 2: a transferable item moves with a V2 transfer, created by the sender and accepted by the receiver',
    { skip },
    async () => {
      // High-level create against the private-by-default registry: the SDK cannot find the unlisted item.
      const unlisted = await minted(alice, 'posters', 'NftMode_Transferable');
      const notListed = await refusal(() => alice.prepareTransfer(unlisted.instrumentId, bob.party));
      log(`step 2: token.v2.transfer.create against the private registry: ${notListed}`);

      // High-level create against the registry that lists the collection, then the receiver accepts.
      const listed = await minted(aliceListed, 'posters', 'NftMode_Transferable');
      const prepared = await eventually(() => aliceListed.prepareTransfer(listed.instrumentId, bob.party));
      const description = DaWalletSdkHolder.describe(prepared);
      const sent = await aliceListed.submit(prepared);
      const transferCid = await pendingOf(bob, listed.instrumentId);
      const received = await eventually(() => bob.accept(transferCid));
      assert.equal((await bob.holdingsOf(listed.instrumentId)).length, 1, 'the receiver holds the item');
      assert.equal((await alice.holdingsOf(listed.instrumentId, true)).length, 0, 'the sender no longer holds it');

      // Lower-level createTransfer against the private registry, with the admin from /registry/metadata/v1/info.
      const direct = await eventually(() => alice.prepareTransferDirect(unlisted.instrumentId, bob.party));
      const sentDirect = await alice.submit(direct);
      const directCid = await pendingOf(bob, unlisted.instrumentId);
      const receivedDirect = await eventually(() => bob.accept(directCid));
      assert.equal((await bob.holdingsOf(unlisted.instrumentId)).length, 1);
      assert.equal((await alice.holdingsOf(unlisted.instrumentId, true)).length, 0);

      steps.transferV2 = {
        highLevelAgainstPrivateRegistry: { refused: notListed },
        highLevel: {
          mintAcceptUpdateId: listed.accepted.updateId,
          createUpdateId: sent.updateId,
          createInterfaceId: sent.interfaceId,
          createChoice: sent.choice,
          createDisclosed: sent.disclosed,
          transferMeta: description.transferMeta,
          acceptUpdateId: received.updateId,
          acceptInterfaceId: received.interfaceId,
          acceptDisclosed: received.disclosed,
        },
        lowLevel: {
          mintAcceptUpdateId: unlisted.accepted.updateId,
          createUpdateId: sentDirect.updateId,
          createInterfaceId: sentDirect.interfaceId,
          createDisclosed: sentDirect.disclosed,
          transferMetaKeys: sentDirect.transferMetaKeys,
          acceptUpdateId: receivedDirect.updateId,
          acceptDisclosed: receivedDirect.disclosed,
        },
      };
      log(`step 2 (high level): create ${sent.updateId}, accept ${received.updateId}`);
      log(`step 2 (lower level): create ${sentDirect.updateId}, accept ${receivedDirect.updateId}`);
    }
  );

  it(
    'step 3: a soulbound item cannot be transferred: the registry refuses, and so does the ledger',
    { skip },
    async () => {
      const soulbound = await minted(aliceListed, 'badges', 'NftMode_Soulbound');
      const heldBefore = await alice.holdingsOf(soulbound.instrumentId);
      assert.equal(heldBefore.length, 1);

      // The registry's transfer factory refuses, through both SDK paths.
      const highLevel = await eventually(async () => {
        const error = await refusal(() => aliceListed.prepareTransfer(soulbound.instrumentId, bob.party));
        assert.ok(error.includes(SOULBOUND_REFUSAL), error);
        return error;
      });
      const lowLevel = await refusal(() => alice.prepareTransferDirect(soulbound.instrumentId, bob.party));
      assert.ok(lowLevel.includes(SOULBOUND_REFUSAL), lowLevel);
      // The SDK rejects with the registry's error body and does not expose the HTTP status, so the harness (not the
      // wallet) asks the transfer factory the same question directly to record the status.
      const now = Date.now();
      const factoryReply = await fetch(`${privateUrl}/registry/transfer-instruction/v2/transfer-factory`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          choiceArguments: {
            transfer: {
              sender: account(alice.party),
              receiver: account(bob.party),
              amount: '1.0',
              instrumentId: { admin, id: soulbound.instrumentId },
              requestedAt: new Date(now - 60_000).toISOString(),
              executeBefore: new Date(now + DAY).toISOString(),
              inputHoldingCids: heldBefore.map((holding) => holding.contractId),
              meta: { values: {} },
            },
            actors: [alice.party],
            extraArgs: { context: { values: {} }, meta: { values: {} } },
          },
          excludeDebugFields: true,
        }),
      });
      const factoryBody = await factoryReply.text();
      assert.equal(factoryReply.status, 400, factoryBody);

      // A deliberate bypass of the registry: the factory and context the registry gave for a transferable item, passed
      // as `prefetched`, so the wallet submits the soulbound transfer anyway. The ledger refuses it on its own.
      const transferable = await minted(alice, 'posters', 'NftMode_Transferable');
      const context = DaWalletSdkHolder.prefetchedOf(
        await eventually(() => alice.prepareTransferDirect(transferable.instrumentId, bob.party))
      );
      const bypass = await alice.prepareTransferDirect(soulbound.instrumentId, bob.party, context);
      const ledger = await refusal(() => alice.submit(bypass));
      assert.ok(ledger.includes(SOULBOUND_REFUSAL), ledger);
      const heldAfter = await alice.holdingsOf(soulbound.instrumentId);
      assert.deepEqual(heldAfter, heldBefore, 'the soulbound item is held unchanged');

      steps.soulboundRefused = {
        mintAcceptUpdateId: soulbound.accepted.updateId,
        registryHttpStatus: factoryReply.status,
        registryHighLevel: highLevel,
        registryLowLevel: lowLevel,
        ledgerBypass: ledger.slice(0, 600),
      };
      log(`step 3: registry transfer factory HTTP ${factoryReply.status}`);
      log(`step 3: registry (high level): ${highLevel}`);
      log(`step 3: registry (lower level): ${lowLevel}`);
      log(`step 3: ledger: ${ledger.slice(0, 300)}`);
    }
  );
});
