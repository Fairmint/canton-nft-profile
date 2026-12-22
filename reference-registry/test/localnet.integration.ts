// SPDX-License-Identifier: Apache-2.0

/**
 * LocalNet integration test: wallets that hold only the registry URL and their own party's Ledger API connection
 * accept, reject and withdraw the reference registry's mint offers and transfers, each with exactly the choice context
 * and disclosed contracts the registry server returned.
 *
 * - Mint offers (a soulbound badge): the holder accepts one and rejects one; the registry withdraws one.
 * - Transfers of a held item (a transferable poster), which lock the sender's holding: the receiver accepts one and
 *   rejects one, the sender withdraws one. The receiver does not see the locked holding, so these show its disclosure
 *   is enough.
 * - A pre-approval, which the holder creates and cancels alone: the registry's mint and another holder's transfer arrive
 *   without an accept. After the cancel a transfer is an offer again, and a mint that names the pre-approval is
 *   refused.
 *
 * Each wallet submits as its own ledger user, which has rights to act as its one party and nothing else, with `actAs`
 * its party and no `readAs`. The registry admin and operator stay on the first participant. The holders are allocated
 * on `FAIRMINT_TEST_HOLDER_LEDGER_API_URL` when it is set (LocalNet's app-user participant, `http://localhost:2975`),
 * where the admin is not hosted; otherwise on the same participant as the admin.
 *
 * Runs against a running LocalNet (`npm run localnet:start` at the repository root) after `npm run build`, and skips
 * when a Ledger JSON API does not answer or the DAR is not built. Environment:
 *
 * - `FAIRMINT_TEST_LEDGER_API_URL` (default `http://localhost:3975`, the app provider's participant)
 * - `FAIRMINT_TEST_HOLDER_LEDGER_API_URL` (default: the same participant)
 * - `FAIRMINT_TEST_SHARED_SECRET` (default `unsafe`), `FAIRMINT_TEST_USER_ID` (default `ledger-api-user`) and
 *   `FAIRMINT_TEST_HOLDER_USER_ID` (default: the same): shared-secret JWTs as `npm run localnet` configures LocalNet.
 *   The admin user of each participant allocates parties and creates the wallets' users, whose tokens are signed the
 *   same way.
 * - `LOCALNET_LEDGER_TOKEN` and `LOCALNET_HOLDER_LEDGER_TOKEN`: fixed tokens instead of shared-secret JWTs. Fixed tokens
 *   cannot be made for new users, so the wallets then submit as the participant's admin user (still with `actAs` their
 *   one party only).
 *
 * The test allocates fresh parties and uploads the NftProfileReference-v01 DAR (which carries its dependencies) to each
 * participant.
 *
 * A second suite runs the Milestone 1 evidence flow (`src/evidence/runner.ts`) and the reviewer-pack verifier
 * (`src/evidence/verify.ts`) end to end, as the DevNet run does: every party on the first participant under one ledger
 * user, the registry server reading as the admin, and a verifier party with no stake in the items. With
 * `FAIRMINT_TEST_EVIDENCE_OUT` set to a file path, it writes the evidence report of its second run there.
 */

import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';

import { NFT_ID_NAMESPACE, NFT_NAME_KEY, templateRef } from '../src/daml.ts';
import { httpRegistry } from '../src/evidence/registry-client.ts';
import { planEvidence, runEvidence } from '../src/evidence/runner.ts';
import { formatVerificationReport, parseReviewerPack, verifyReviewerPack } from '../src/evidence/verify.ts';
import { JsonApiLedger } from '../src/ledger.ts';
import { Registry } from '../src/registry.ts';
import { createRegistryServer } from '../src/server.ts';

const trimmed = (url: string) => url.replace(/\/+$/, '');
const ADMIN_LEDGER_URL = trimmed(process.env.FAIRMINT_TEST_LEDGER_API_URL ?? 'http://localhost:3975');
const HOLDER_LEDGER_URL = trimmed(process.env.FAIRMINT_TEST_HOLDER_LEDGER_API_URL ?? ADMIN_LEDGER_URL);
const ADMIN_USER_ID = process.env.FAIRMINT_TEST_USER_ID ?? 'ledger-api-user';
const HOLDER_ADMIN_USER_ID = process.env.FAIRMINT_TEST_HOLDER_USER_ID ?? ADMIN_USER_ID;
const SHARED_SECRET = process.env.FAIRMINT_TEST_SHARED_SECRET ?? 'unsafe';
const DAR_DIRECTORY = join(
  import.meta.dirname,
  '..',
  '..',
  'generated',
  'build',
  'NftProfileReference-v01',
  '.daml',
  'dist'
);
/** The DAR the build made; the build directory holds one version. */
const DAR = join(
  DAR_DIRECTORY,
  (existsSync(DAR_DIRECTORY) ? readdirSync(DAR_DIRECTORY) : []).find((file) => file.endsWith('.dar')) ??
    'NftProfileReference-v01.dar'
);
const TRANSFER_INSTRUCTION_V2 =
  '#splice-api-token-transfer-instruction-v2:Splice.Api.Token.TransferInstructionV2:TransferInstruction';
const TRANSFER_FACTORY_V2 =
  '#splice-api-token-transfer-instruction-v2:Splice.Api.Token.TransferInstructionV2:TransferFactory';
const HOLDING_V2 = '#splice-api-token-holding-v2:Splice.Api.Token.HoldingV2:Holding';
const DAY = 86_400_000;

function sharedSecretJwt(userId: string): string {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const unsigned = `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({ sub: userId, aud: 'https://canton.network.global' })}`;
  return `${unsigned}.${createHmac('sha256', SHARED_SECRET).update(unsigned).digest('base64url')}`;
}

/** One Ledger API connection: a participant and a ledger user. */
class Connection {
  readonly url: string;
  readonly userId: string;
  readonly token: string;

  constructor(url: string, userId: string, token: string) {
    this.url = url;
    this.userId = userId;
    this.token = token;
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
    if (!response.ok) throw new Error(`${method} ${this.url}${path}: HTTP ${response.status} ${text.slice(0, 1000)}`);
    return text === '' ? undefined : JSON.parse(text);
  }

  async submit(actAs: string[], commands: unknown[], disclosedContracts: unknown[] = []): Promise<any> {
    return this.call('POST', '/v2/commands/submit-and-wait-for-transaction', {
      commands: { commands, commandId: randomUUID(), userId: this.userId, actAs, readAs: [], disclosedContracts },
    });
  }

  async activeContracts(party: string, filter: unknown): Promise<any[]> {
    const end = await this.call('GET', '/v2/state/ledger-end');
    const items = await this.call('POST', '/v2/state/active-contracts', {
      activeAtOffset: end.offset,
      eventFormat: { filtersByParty: { [party]: { cumulative: [{ identifierFilter: filter }] } }, verbose: true },
    });
    return (items as any[]).flatMap((item) =>
      item.contractEntry?.JsActiveContract ? [item.contractEntry.JsActiveContract.createdEvent] : []
    );
  }

  async allocateParty(hint: string): Promise<string> {
    const result = await this.call('POST', '/v2/parties', {
      partyIdHint: `${hint}-${randomUUID().slice(0, 8)}`,
      identityProviderId: '',
    });
    return result.partyDetails.party as string;
  }

  async grantActAs(userId: string, party: string): Promise<void> {
    await this.call('POST', `/v2/users/${encodeURIComponent(userId)}/rights`, {
      userId,
      identityProviderId: '',
      rights: [{ kind: { CanActAs: { value: { party } } } }],
    });
  }

  /** A connection for a new ledger user that can act as this one party only, or this connection with a fixed token. */
  async userFor(party: string, fixedToken: boolean): Promise<Connection> {
    if (fixedToken) {
      await this.grantActAs(this.userId, party);
      return this;
    }
    const userId = `nft-wallet-${randomUUID().slice(0, 8)}`;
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
    return new Connection(this.url, userId, sharedSecretJwt(userId));
  }
}

const ADMIN_CONNECTION = new Connection(
  ADMIN_LEDGER_URL,
  ADMIN_USER_ID,
  process.env.LOCALNET_LEDGER_TOKEN ?? sharedSecretJwt(ADMIN_USER_ID)
);
const HOLDER_PARTICIPANT = new Connection(
  HOLDER_LEDGER_URL,
  HOLDER_ADMIN_USER_ID,
  process.env.LOCALNET_HOLDER_LEDGER_TOKEN ??
    (HOLDER_LEDGER_URL === ADMIN_LEDGER_URL ? ADMIN_CONNECTION.token : sharedSecretJwt(HOLDER_ADMIN_USER_ID))
);
const FIXED_HOLDER_TOKEN =
  process.env.LOCALNET_HOLDER_LEDGER_TOKEN !== undefined ||
  (HOLDER_LEDGER_URL === ADMIN_LEDGER_URL && process.env.LOCALNET_LEDGER_TOKEN !== undefined);

/** Why the test cannot run here, or undefined when LocalNet is up and the DAR is built. */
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

/** Retries while a party allocated on the other participant is not yet known to this one. */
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

function createdEvents(transaction: any): any[] {
  return (transaction.transaction.events as any[]).flatMap((event) => (event.CreatedEvent ? [event.CreatedEvent] : []));
}

function account(party: string) {
  return { owner: party, provider: null, id: '' };
}

const noMeta = { values: {} };

interface Context {
  choiceContextData: { values: Record<string, unknown> };
  disclosedContracts: { templateId: string; contractId: string }[];
}

/** A wallet: one party, its own Ledger API connection, and the registry URL. Nothing else. */
class Wallet {
  readonly party: string;
  private readonly connection: Connection;
  private readonly registryUrl: string;

  constructor(party: string, connection: Connection, registryUrl: string) {
    this.party = party;
    this.connection = connection;
    this.registryUrl = registryUrl;
  }

  private async registry(path: string, body: unknown): Promise<any> {
    const response = await fetch(`${this.registryUrl}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const text = await response.text();
    assert.equal(response.status, 200, `${path}: ${text}`);
    return JSON.parse(text);
  }

  /** The pending transfer instruction of an instrument, found through the V2 interface as any CIP-0112 wallet would. */
  async instructionOf(instrumentId: string): Promise<string> {
    const found = (
      await this.connection.activeContracts(this.party, {
        InterfaceFilter: {
          value: { interfaceId: TRANSFER_INSTRUCTION_V2, includeInterfaceView: true, includeCreatedEventBlob: false },
        },
      })
    ).filter((event) =>
      (event.interfaceViews as any[]).some((view) => view.viewValue?.transfer?.instrumentId?.id === instrumentId)
    );
    assert.equal(found.length, 1, `one pending instruction for ${instrumentId}`);
    return found[0].contractId as string;
  }

  /** This wallet's unlocked holding of an instrument, through the V2 holding interface. */
  async holdingOf(instrumentId: string): Promise<string | undefined> {
    const found = (
      await this.connection.activeContracts(this.party, {
        InterfaceFilter: {
          value: { interfaceId: HOLDING_V2, includeInterfaceView: true, includeCreatedEventBlob: false },
        },
      })
    ).filter((event) =>
      (event.interfaceViews as any[]).some(
        (view) =>
          view.viewValue?.instrumentId?.id === instrumentId &&
          view.viewValue?.account?.owner === this.party &&
          view.viewValue?.lock === null
      )
    );
    assert.ok(found.length <= 1);
    return found[0]?.contractId as string | undefined;
  }

  async context(instructionCid: string, action: 'accept' | 'reject' | 'withdraw'): Promise<Context> {
    return this.registry(
      `/registry/transfer-instruction/v2/${encodeURIComponent(instructionCid)}/choice-contexts/${action}`,
      { excludeDebugFields: true }
    );
  }

  /** Accepts, rejects or withdraws with exactly the context and disclosed contracts the registry returned. */
  async decide(instructionCid: string, action: 'accept' | 'reject' | 'withdraw'): Promise<Context> {
    // The registry reads the admin's participant, which may see the instruction a moment after the wallet's does.
    const context = await eventually(() => this.context(instructionCid, action));
    const choice = { accept: 'Accept', reject: 'Reject', withdraw: 'Withdraw' }[action];
    await this.connection.submit(
      [this.party],
      [
        {
          ExerciseCommand: {
            templateId: TRANSFER_INSTRUCTION_V2,
            contractId: instructionCid,
            choice: `TransferInstruction_${choice}`,
            choiceArgument: {
              actors: [this.party],
              extraArgs: { context: context.choiceContextData, meta: noMeta },
            },
          },
        },
      ],
      context.disclosedContracts
    );
    return context;
  }

  /** Pre-approves the registry for one collection, transfers included; needs no registry server. */
  async preapprove(admin: string, operators: string[], collectionId: string): Promise<string> {
    const created = await this.connection.submit(
      [this.party],
      [
        {
          CreateCommand: {
            templateId: templateRef('NftPreapproval'),
            createArguments: {
              admin,
              account: account(this.party),
              operators,
              collectionIds: [collectionId],
              coversTransfers: true,
              expiresAt: null,
            },
          },
        },
      ]
    );
    return createdEvents(created)[0].contractId as string;
  }

  async cancelPreapproval(preapprovalCid: string): Promise<void> {
    await this.connection.submit(
      [this.party],
      [
        {
          ExerciseCommand: {
            templateId: templateRef('NftPreapproval'),
            contractId: preapprovalCid,
            choice: 'NftPreapproval_Cancel',
            choiceArgument: { party: this.party },
          },
        },
      ]
    );
  }

  /**
   * Sends a held item to another account through the registry's V2 transfer factory, with only the sender's actors, and
   * expects the registry to announce the given kind of transfer.
   */
  async send(admin: string, instrumentId: string, receiver: string, kind: 'offer' | 'direct'): Promise<Context> {
    const holdingCid = await this.holdingOf(instrumentId);
    assert.ok(holdingCid !== undefined, `${instrumentId} is held`);
    const now = Date.now();
    const transfer = {
      sender: account(this.party),
      receiver: account(receiver),
      amount: '1.0',
      instrumentId: { admin, id: instrumentId },
      requestedAt: new Date(now - 60_000).toISOString(),
      executeBefore: new Date(now + DAY).toISOString(),
      inputHoldingCids: [holdingCid],
      meta: noMeta,
    };
    const actors = [this.party];
    // The registry reads the admin's participant, which may see the holding or pre-approval a moment later.
    const factory = await eventually(async () => {
      const answer = await this.registry('/registry/transfer-instruction/v2/transfer-factory', {
        choiceArguments: { transfer, actors, extraArgs: { context: { values: {} }, meta: noMeta } },
        excludeDebugFields: true,
      });
      assert.equal(answer.transferKind, kind);
      return answer;
    });
    await this.connection.submit(
      [this.party],
      [
        {
          ExerciseCommand: {
            templateId: TRANSFER_FACTORY_V2,
            contractId: factory.factoryId,
            choice: 'TransferFactory_Transfer',
            choiceArgument: {
              transfer,
              actors,
              extraArgs: { context: factory.choiceContext.choiceContextData, meta: noMeta },
            },
          },
        },
      ],
      factory.choiceContext.disclosedContracts
    );
    return factory.choiceContext;
  }
}

const isRules = (disclosed: { templateId: string }) => disclosed.templateId.endsWith(':NftRules');
const isHolding = (disclosed: { templateId: string }) => disclosed.templateId.endsWith(':NftHolding');

describe('LocalNet: wallets accept, reject and withdraw through the reference registry', async () => {
  const reason = await skipReason();
  const skip = reason ?? false;

  let admin = '';
  let operator = '';
  let rulesCid = '';
  let registryUrl = '';
  let server: ReturnType<typeof createRegistryServer> | undefined;
  let registryWallet: Wallet;
  let alice: Wallet;
  let bob: Wallet;

  type Mode = 'NftMode_Soulbound' | 'NftMode_Transferable';

  /** Submits a mint offer as the registry alone, which completes at once with a pre-approval; returns its item's id. */
  async function submitMint(receiver: string, collectionId: string, mode: Mode, preapprovalCid: string | null) {
    const instrumentId = `${NFT_ID_NAMESPACE}${collectionId}/${randomUUID()}`;
    const now = Date.now();
    await ADMIN_CONNECTION.submit(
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
                meta: { values: { [NFT_NAME_KEY]: `Integration ${collectionId}` } },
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
              reason: 'integration test',
              preapprovalCid,
            },
          },
        },
      ]
    );
    return instrumentId;
  }

  /** A mint offer from the registry to a holder; returns the instrument id. */
  const offerMint = async (receiver: string, collectionId: string, mode: Mode) =>
    eventually(() => submitMint(receiver, collectionId, mode, null));

  /** A transferable item held by Alice. */
  async function posterHeldByAlice(): Promise<string> {
    const instrumentId = await offerMint(alice.party, 'posters', 'NftMode_Transferable');
    await eventually(async () => alice.decide(await alice.instructionOf(instrumentId), 'accept'));
    return instrumentId;
  }

  before(async () => {
    if (reason !== undefined) return;
    const dar = readFileSync(DAR);
    for (const connection of HOLDER_LEDGER_URL === ADMIN_LEDGER_URL
      ? [ADMIN_CONNECTION]
      : [ADMIN_CONNECTION, HOLDER_PARTICIPANT]) {
      await connection.call('POST', '/v2/packages', dar, 'application/octet-stream');
    }
    admin = await ADMIN_CONNECTION.allocateParty('nft-registry');
    operator = await ADMIN_CONNECTION.allocateParty('nft-operator');
    for (const party of [admin, operator]) await ADMIN_CONNECTION.grantActAs(ADMIN_USER_ID, party);
    const aliceParty = await HOLDER_PARTICIPANT.allocateParty('nft-holder-a');
    const bobParty = await HOLDER_PARTICIPANT.allocateParty('nft-holder-b');

    const created = await ADMIN_CONNECTION.submit(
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
    rulesCid = createdEvents(created)[0].contractId as string;

    // The registry server reads the ledger as the admin.
    server = createRegistryServer(
      new Registry({
        ledger: new JsonApiLedger({ url: ADMIN_LEDGER_URL, adminParty: admin, token: ADMIN_CONNECTION.token }),
        adminParty: admin,
      })
    );
    await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', resolve));
    registryUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    registryWallet = new Wallet(admin, ADMIN_CONNECTION, registryUrl);
    alice = new Wallet(aliceParty, await HOLDER_PARTICIPANT.userFor(aliceParty, FIXED_HOLDER_TOKEN), registryUrl);
    bob = new Wallet(bobParty, await HOLDER_PARTICIPANT.userFor(bobParty, FIXED_HOLDER_TOKEN), registryUrl);
  });

  after(async () => {
    if (server !== undefined) await new Promise<void>((resolve) => server?.close(() => resolve()));
  });

  it('a holder accepts a mint offer; the item is private and found by id', { skip }, async () => {
    const instrumentId = await offerMint(alice.party, 'badges', 'NftMode_Soulbound');
    const offerCid = await eventually(() => alice.instructionOf(instrumentId));

    const listed = await (await fetch(`${registryUrl}/registry/metadata/v1/instruments`)).json();
    assert.deepEqual(listed, { instruments: [] });
    const instrument = await fetch(
      `${registryUrl}/registry/metadata/v1/instruments/${encodeURIComponent(instrumentId)}`
    );
    assert.equal(instrument.status, 200);
    assert.equal(((await instrument.json()) as { decimals: number }).decimals, 0);

    const context = await alice.decide(offerCid, 'accept');
    assert.deepEqual(context.disclosedContracts.map(isRules), [true]);
    assert.ok((await alice.holdingOf(instrumentId)) !== undefined);
  });

  it('a holder rejects a mint offer, and nothing is issued', { skip }, async () => {
    const instrumentId = await offerMint(alice.party, 'badges', 'NftMode_Soulbound');
    await alice.decide(await eventually(() => alice.instructionOf(instrumentId)), 'reject');
    assert.equal(await alice.holdingOf(instrumentId), undefined);
    await eventually(async () => {
      const instrument = await fetch(
        `${registryUrl}/registry/metadata/v1/instruments/${encodeURIComponent(instrumentId)}`
      );
      assert.equal(instrument.status, 404);
    });
  });

  it('the registry withdraws a mint offer with the withdraw context', { skip }, async () => {
    const instrumentId = await offerMint(alice.party, 'badges', 'NftMode_Soulbound');
    const offerCid = await eventually(() => alice.instructionOf(instrumentId));
    await registryWallet.decide(offerCid, 'withdraw');
    const pending = await alice.context(offerCid, 'accept').then(
      () => true,
      () => false
    );
    assert.equal(pending, false);
    assert.equal(await alice.holdingOf(instrumentId), undefined);
  });

  it('the receiver of a transfer accepts with the locked holding it does not see disclosed', { skip }, async () => {
    const instrumentId = await posterHeldByAlice();
    await alice.send(admin, instrumentId, bob.party, 'offer');
    const transferCid = await bob.instructionOf(instrumentId);
    const context = await bob.decide(transferCid, 'accept');
    assert.deepEqual(context.disclosedContracts.map(isRules), [true, false]);
    assert.deepEqual(context.disclosedContracts.map(isHolding), [false, true]);
    assert.ok((await bob.holdingOf(instrumentId)) !== undefined);
    assert.equal(await alice.holdingOf(instrumentId), undefined);
  });

  it(
    'the receiver rejects a transfer and the sender withdraws one; the item returns to the sender',
    { skip },
    async () => {
      const instrumentId = await posterHeldByAlice();

      await alice.send(admin, instrumentId, bob.party, 'offer');
      const rejected = await bob.decide(await bob.instructionOf(instrumentId), 'reject');
      assert.deepEqual(rejected.disclosedContracts.map(isHolding), [false, true]);
      assert.ok((await alice.holdingOf(instrumentId)) !== undefined);

      await alice.send(admin, instrumentId, bob.party, 'offer');
      await alice.decide(await alice.instructionOf(instrumentId), 'withdraw');
      assert.ok((await alice.holdingOf(instrumentId)) !== undefined);
      assert.equal(await bob.holdingOf(instrumentId), undefined);
    }
  );

  it('a pre-approved receiver gets a mint and a transfer without an accept, until it cancels', { skip }, async () => {
    const preapprovalCid = await bob.preapprove(admin, [operator], 'posters');
    const mint = async () => submitMint(bob.party, 'posters', 'NftMode_Transferable', preapprovalCid);

    const minted = await eventually(mint);
    await eventually(async () => assert.ok((await bob.holdingOf(minted)) !== undefined));
    await assert.rejects(bob.instructionOf(minted), { name: 'AssertionError', actual: 0, expected: 1 });

    const sent = await posterHeldByAlice();
    const context = await alice.send(admin, sent, bob.party, 'direct');
    assert.deepEqual(context.disclosedContracts.map(isRules), [true, false]);
    assert.equal(context.disclosedContracts[1]?.contractId, preapprovalCid);
    await eventually(async () => assert.ok((await bob.holdingOf(sent)) !== undefined));
    assert.equal(await alice.holdingOf(sent), undefined);

    await bob.cancelPreapproval(preapprovalCid);
    assert.ok((await bob.holdingOf(minted)) !== undefined);

    const offered = await posterHeldByAlice();
    await alice.send(admin, offered, bob.party, 'offer');
    const offerCid = await eventually(() => bob.instructionOf(offered));
    assert.equal(await bob.holdingOf(offered), undefined);
    await bob.decide(offerCid, 'accept');
    assert.ok((await bob.holdingOf(offered)) !== undefined);

    // The registry's participant has seen the cancel: it answered with an offer.
    await assert.rejects(mint(), /CONTRACT_NOT_FOUND|CONTRACT_NOT_ACTIVE|INACTIVE_CONTRACTS/);
  });
});

describe('LocalNet: the Milestone 1 evidence run and the reviewer-pack verifier', async () => {
  const reason = await skipReason();
  const skip = reason ?? false;

  let server: ReturnType<typeof createRegistryServer> | undefined;
  let registryUrl = '';
  let parties = { admin: '', operator: '', holderA: '', holderB: '' };
  let verifier = '';
  // One ledger user acts as every party, as on DevNet: the parties are separated by the ledger's authorization of
  // each submission, not by separate users or nodes.
  const auth = () => ({ userId: ADMIN_USER_ID, token: ADMIN_CONNECTION.token });

  before(async () => {
    if (reason !== undefined) return;
    await ADMIN_CONNECTION.call('POST', '/v2/packages', readFileSync(DAR), 'application/octet-stream');
    parties = {
      admin: await ADMIN_CONNECTION.allocateParty('nft-evidence-registry'),
      operator: await ADMIN_CONNECTION.allocateParty('nft-evidence-operator'),
      holderA: await ADMIN_CONNECTION.allocateParty('nft-evidence-holder-a'),
      holderB: await ADMIN_CONNECTION.allocateParty('nft-evidence-holder-b'),
    };
    verifier = await ADMIN_CONNECTION.allocateParty('nft-evidence-verifier');
    for (const party of [...Object.values(parties), verifier]) await ADMIN_CONNECTION.grantActAs(ADMIN_USER_ID, party);

    server = createRegistryServer(
      new Registry({
        ledger: new JsonApiLedger({ url: ADMIN_LEDGER_URL, adminParty: parties.admin, token: ADMIN_CONNECTION.token }),
        adminParty: parties.admin,
        operators: [parties.operator],
      })
    );
    await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', resolve));
    registryUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  after(async () => {
    if (server !== undefined) await new Promise<void>((resolve) => server?.close(() => resolve()));
  });

  it('runs twice, reusing the rules, and every published item verifies', { skip }, async () => {
    const options = { ledgerApiUrl: ADMIN_LEDGER_URL, auth, parties, registry: httpRegistry(registryUrl) };
    const plan = await planEvidence(options);
    assert.equal(plan.ready, true, plan.problems.join('; '));
    assert.equal(plan.rules, null);
    assert.equal(plan.collectionsToDeclare.length, 2);

    const first = await runEvidence(options);
    assert.deepEqual(first.packages, plan.packages);
    assert.equal(first.synchronizerId, plan.synchronizerId);
    assert.ok(first.mintedItems.every((item) => item.synchronizerId === first.synchronizerId));
    assert.ok(first.mintedItems.every((item) => item.templateId.startsWith(`${first.packages[0]?.packageId}:`)));
    assert.equal(first.steps[0]?.name, 'create-rules');
    assert.ok(first.steps.every((step) => step.updateId !== undefined && step.updateId !== ''));
    assert.equal(first.soulboundTransferRefused.registry.status, 400);
    assert.match(first.soulboundTransferRefused.ledger.error, /soulbound item cannot be transferred/);
    assert.ok(first.mintedItems.every((item) => item.createdEventBlob !== ''));

    const second = await runEvidence(options);
    assert.equal(second.steps[0]?.name, 'rules');
    assert.equal(second.steps[0]?.reusedPackageId, first.packages[0]?.packageId);
    const lastRules = first.steps.filter((step) => step.name.startsWith('declare-collection')).at(-1);
    assert.equal(second.steps[0]?.contractIds.rules, lastRules?.contractIds.rules);

    const out = process.env.FAIRMINT_TEST_EVIDENCE_OUT;
    if (out !== undefined && out !== '') writeFileSync(out, `${JSON.stringify(second, null, 2)}\n`);

    // The verifier reads the published JSON, as a reviewer would.
    const pack = parseReviewerPack(JSON.parse(JSON.stringify(second)));
    const verification = await verifyReviewerPack(pack, { ledgerApiUrl: ADMIN_LEDGER_URL, auth, verifier });
    assert.equal(verification.passed, true, formatVerificationReport(verification));
    assert.equal(verification.packages[0]?.packageId, second.packages[0]?.packageId);
    assert.equal(verification.synchronizerId, second.synchronizerId);
    assert.deepEqual(
      verification.items.map((item) => item.result?.holdingView.account.owner),
      [parties.holderB, parties.holderA]
    );

    // An item that moved on is no longer active, so its blob no longer verifies.
    const moved = await verifyReviewerPack(
      { ...pack, items: [second.mintedItems[0] as (typeof pack.items)[number]] },
      { ledgerApiUrl: ADMIN_LEDGER_URL, auth, verifier }
    );
    assert.equal(moved.passed, false);
  });
});
