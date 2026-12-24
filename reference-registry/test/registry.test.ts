// SPDX-License-Identifier: Apache-2.0

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { NO_OWNER_V1, RULES_CONTEXT_KEY, type Account, type NftAllocation, type NftPreapproval } from '../src/daml.ts';
import { LedgerError, type ActiveContract, type ActiveContractsOptions } from '../src/ledger.ts';
import {
  INSTRUMENT_NOT_FOUND,
  REGISTRY_SUPPORTED_APIS,
  Registry,
  RegistryError,
  SOULBOUND_SUPPORTED_APIS,
  disclose,
  instrumentOf,
  type Instrument,
  type InstrumentQuery,
  type InstrumentSource,
} from '../src/registry.ts';
import {
  ADMIN,
  ALICE,
  BOB,
  BURN_ACCOUNT,
  FakeLedger,
  MINT_ACCOUNT,
  OPERATOR,
  OTHER_ADMIN,
  SOULBOUND,
  TRANSFERABLE,
  basic,
  contract,
  holding,
  instrumentIdText,
  mintOffer,
  pendingTransfer,
  preapproval,
  rules,
} from './fixtures.ts';

const NOW = new Date('2026-11-15T12:00:00Z');

function registry(ledger: FakeLedger, options: { listed?: string[]; withheld?: string[]; operators?: string[] } = {}) {
  return new Registry({
    ledger,
    adminParty: ADMIN,
    listedCollections: options.listed ?? [],
    withheldCollections: options.withheld ?? [],
    ...(options.operators !== undefined && { operators: options.operators }),
    now: () => NOW,
  });
}

async function rejects(promise: Promise<unknown>, status: number, message?: string): Promise<void> {
  await assert.rejects(promise, (error: unknown) => {
    assert.ok(error instanceof RegistryError, `expected a RegistryError, got ${String(error)}`);
    assert.equal(error.status, status);
    if (message !== undefined) assert.equal(error.message, message);
    return true;
  });
}

/** One registry: a listed collection of posters, an unlisted (private) collection of certificates, a withheld one. */
function populatedLedger(): FakeLedger {
  return new FakeLedger([
    rules('rules-1'),
    holding('h-poster-1', ALICE, 'posters', '1', TRANSFERABLE, { name: 'Poster 1' }),
    holding('h-poster-2', BOB, 'posters', '2', TRANSFERABLE),
    mintOffer('offer-poster-3', BOB, 'posters', '3', TRANSFERABLE),
    holding('h-cert', ALICE, 'certificates', '0b6f6c1e-5b0e-4d55-9a53-2f1f0b7c9e21', SOULBOUND, {
      name: 'Certificate',
    }),
    mintOffer('offer-cert', BOB, 'certificates', '6a1e1d5c-2f43-4b8e-9c47-0d8e3c1b2a90', SOULBOUND),
    holding('h-sealed', ALICE, 'sealed', 'x', TRANSFERABLE),
    holding('h-foreign', ALICE, 'posters', '99', TRANSFERABLE, { admin: OTHER_ADMIN }),
  ]);
}

describe('registry info', () => {
  it('names the admin and every API the reference package speaks', () => {
    const info = registry(new FakeLedger([])).info();
    assert.equal(info.adminId, ADMIN);
    assert.deepEqual(info.supportedApis, REGISTRY_SUPPORTED_APIS);
    assert.equal(info.supportedApis['splice-api-token-transfer-instruction-v2'], 0);
    assert.equal(info.supportedApis['splice-api-token-allocation-v2'], 0);
  });
});

describe('listInstruments: private by default', () => {
  it('lists nothing when no collection is marked public', async () => {
    const result = await registry(populatedLedger()).listInstruments(25, undefined);
    assert.deepEqual(result, { instruments: [] });
  });

  it('lists only the public collections, never another admin’s or a withheld one', async () => {
    const result = await registry(populatedLedger(), {
      listed: ['posters', 'sealed'],
      withheld: ['sealed'],
    }).listInstruments(25, undefined);
    assert.deepEqual(
      result.instruments.map((instrument) => instrument.id),
      [instrumentIdText('posters', '1'), instrumentIdText('posters', '2'), instrumentIdText('posters', '3')]
    );
    assert.equal(result.nextPageToken, undefined);
  });

  it('describes each item as one whole instrument; an offered item has no supply yet', async () => {
    const { instruments } = await registry(populatedLedger(), { listed: ['posters'] }).listInstruments(25, undefined);
    const [first, second, offered] = instruments;
    assert.deepEqual(first, {
      id: instrumentIdText('posters', '1'),
      name: 'Poster 1',
      symbol: 'posters',
      totalSupply: '1',
      totalSupplyAsOf: NOW.toISOString(),
      decimals: 0,
      supportedApis: REGISTRY_SUPPORTED_APIS,
      accountInputFieldsToShow: ['provider', 'accountId'],
      showAccountInputFields: true,
    });
    assert.equal(second?.name, '2', 'without a name the token id is shown');
    assert.equal(offered?.totalSupply, '0');
    assert.equal(offered?.name, 'Offered 3');
  });

  it('pages by the last id of the previous page', async () => {
    const r = registry(populatedLedger(), { listed: ['posters'] });
    const page1 = await r.listInstruments(2, undefined);
    assert.equal(page1.instruments.length, 2);
    assert.equal(page1.nextPageToken, instrumentIdText('posters', '2'));
    const page2 = await r.listInstruments(2, page1.nextPageToken);
    assert.deepEqual(
      page2.instruments.map((instrument) => instrument.id),
      [instrumentIdText('posters', '3')]
    );
    assert.equal(page2.nextPageToken, undefined);
  });
});

describe('getInstrument', () => {
  it('answers for an unlisted item by its id, with the soulbound APIs only', async () => {
    const id = instrumentIdText('certificates', '0b6f6c1e-5b0e-4d55-9a53-2f1f0b7c9e21');
    const instrument = await registry(populatedLedger()).getInstrument(id);
    assert.equal(instrument.id, id);
    assert.equal(instrument.decimals, 0);
    assert.deepEqual(instrument.supportedApis, SOULBOUND_SUPPORTED_APIS);
    assert.equal(instrument.supportedApis['splice-api-token-allocation-v2'], undefined);
    assert.equal('accountInputFieldsToShow' in instrument, false, 'a soulbound item is never transferred');
    assert.equal('showAccountInputFields' in instrument, false);
  });

  it('answers for an item a pending mint offer would issue', async () => {
    const id = instrumentIdText('certificates', '6a1e1d5c-2f43-4b8e-9c47-0d8e3c1b2a90');
    assert.equal((await registry(populatedLedger()).getInstrument(id)).totalSupply, '0');
  });

  it('gives an unknown, withheld, foreign, malformed or burned id the same 404', async () => {
    const r = registry(populatedLedger(), { withheld: ['sealed'] });
    for (const id of [
      instrumentIdText('certificates', '00000000-0000-4000-8000-000000000000'),
      instrumentIdText('sealed', 'x'),
      instrumentIdText('posters', '99'),
      'not-an-nft-id',
      instrumentIdText('', 'x'),
    ]) {
      await rejects(r.getInstrument(id), 404, INSTRUMENT_NOT_FOUND);
    }
  });
});

describe('transfer-instruction choice contexts', () => {
  it('passes the rules under nft-profile-reference/rules and discloses the rules and the locked holding', async () => {
    const id = instrumentIdText('posters', '1');
    const ledger = new FakeLedger([
      rules('rules-1'),
      holding('h-locked', ALICE, 'posters', '1', TRANSFERABLE, { locked: true }),
      pendingTransfer('ti-1', ALICE, BOB, id, 'h-locked'),
    ]);
    const context = await registry(ledger).transferInstructionContext('ti-1', false);
    assert.deepEqual(context.choiceContextData, {
      values: { [RULES_CONTEXT_KEY]: { tag: 'AV_ContractId', value: 'rules-1' } },
    });
    assert.deepEqual(
      context.disclosedContracts.map((disclosed) => disclosed.contractId),
      ['rules-1', 'h-locked']
    );
    const [disclosedRules] = context.disclosedContracts;
    assert.equal(disclosedRules?.createdEventBlob, 'blob-of-rules-1');
    assert.equal(disclosedRules?.synchronizerId, 'global-domain::fixture');
    assert.match(disclosedRules?.templateId ?? '', /:Nft\.Profile\.Reference:NftRules$/);
    assert.equal(disclosedRules?.debugPackageName, 'NftProfileReference-v01');
  });

  it('for a mint offer discloses only the rules (it locks no holding)', async () => {
    const ledger = new FakeLedger([rules('rules-1'), mintOffer('offer-1', BOB, 'certificates', 'c1', SOULBOUND)]);
    const context = await registry(ledger).transferInstructionContext('offer-1', true);
    assert.deepEqual(context.disclosedContracts, [
      {
        templateId: ledger.contracts[0]?.templateId,
        contractId: 'rules-1',
        createdEventBlob: 'blob-of-rules-1',
        synchronizerId: 'global-domain::fixture',
      },
    ]);
  });

  it('leaves out a locked holding that is no longer active', async () => {
    const ledger = new FakeLedger([
      rules('rules-1'),
      pendingTransfer('ti-1', ALICE, BOB, instrumentIdText('posters', '1'), 'h-gone'),
    ]);
    const context = await registry(ledger).transferInstructionContext('ti-1', true);
    assert.deepEqual(
      context.disclosedContracts.map((disclosed) => disclosed.contractId),
      ['rules-1']
    );
  });

  it('picks the rules contract whose operators the instruction names', async () => {
    const ledger = new FakeLedger([
      rules('rules-a', ['op-a::fixture']),
      rules('rules-b', [OPERATOR]),
      mintOffer('offer-1', BOB, 'certificates', 'c1', SOULBOUND),
    ]);
    const context = await registry(ledger).transferInstructionContext('offer-1', true);
    assert.equal(context.choiceContextData.values[RULES_CONTEXT_KEY]?.value, 'rules-b');
  });

  it('answers 404 for an unknown id, another admin’s instruction or another template', async () => {
    const foreign = mintOffer('offer-foreign', BOB, 'posters', '7', TRANSFERABLE);
    foreign.payload.admin = OTHER_ADMIN;
    const notAnInstruction = holding('h-1', ALICE, 'posters', '1', TRANSFERABLE);
    const ledger = new FakeLedger([rules('rules-1'), foreign, notAnInstruction]);
    const r = registry(ledger);
    for (const id of ['missing', 'offer-foreign', 'h-1']) {
      await rejects(r.transferInstructionContext(id, true), 404, 'transfer instruction not found');
    }
  });

  it('answers 404 when the registry has no rules, 409 when several match', async () => {
    await rejects(
      registry(new FakeLedger([mintOffer('offer-1', BOB, 'c', '1', SOULBOUND)])).transferInstructionContext(
        'offer-1',
        true
      ),
      404
    );
    await rejects(
      registry(
        new FakeLedger([rules('rules-1'), rules('rules-2'), mintOffer('offer-1', BOB, 'c', '1', SOULBOUND)])
      ).transferInstructionContext('offer-1', true),
      409
    );
  });
});

/** A request that sends `h-cert`'s instrument from ALICE when it names `h-cert`, and the first poster otherwise. */
function v2TransferRequest(holdingCid: string, receiver: Account, actors: string[], admin = ADMIN) {
  const id = holdingCid === 'h-cert' ? instrumentIdText('certificates', 'c1') : instrumentIdText('posters', '1');
  return {
    choiceArguments: {
      transfer: {
        sender: basic(ALICE),
        receiver,
        amount: '1.0',
        instrumentId: { admin, id },
        requestedAt: '2026-11-15T00:00:00Z',
        executeBefore: '2026-11-16T00:00:00Z',
        inputHoldingCids: [holdingCid],
        meta: { values: {} },
      },
      actors,
      extraArgs: { context: { values: {} }, meta: { values: {} } },
    },
  };
}

describe('transfer factory', () => {
  const ledger = (): FakeLedger =>
    new FakeLedger([
      rules('rules-1'),
      holding('h-1', ALICE, 'posters', '1', TRANSFERABLE),
      holding('h-cert', ALICE, 'certificates', 'c1', SOULBOUND),
    ]);

  it('returns the rules as factory with an empty context, disclosing them', async () => {
    const result = await registry(ledger()).transferFactory('v2', v2TransferRequest('h-1', basic(BOB), [ALICE]), true);
    assert.equal(result.factoryId, 'rules-1');
    assert.equal(result.transferKind, 'offer');
    assert.deepEqual(result.choiceContext.choiceContextData, { values: {} });
    assert.deepEqual(
      result.choiceContext.disclosedContracts.map((disclosed) => disclosed.contractId),
      ['rules-1']
    );
  });

  it('reports a direct transfer when the actors include the receiver, and a burn as direct', async () => {
    const r = registry(ledger());
    assert.equal(
      (await r.transferFactory('v2', v2TransferRequest('h-1', basic(BOB), [ALICE, BOB]), true)).transferKind,
      'direct'
    );
    assert.equal(
      (await r.transferFactory('v2', v2TransferRequest('h-cert', BURN_ACCOUNT, [ALICE]), true)).transferKind,
      'direct'
    );
  });

  describe('with a pre-approval of the receiver', () => {
    const withPreapprovals = (...preapprovals: ActiveContract[]) =>
      registry(new FakeLedger([...ledger().contracts, ...preapprovals]));
    const send = (r: Registry, receiver = basic(BOB)) =>
      r.transferFactory('v2', v2TransferRequest('h-1', receiver, [ALICE]), true);

    it('answers direct, names the pre-approval in the context and discloses it', async () => {
      const r = withPreapprovals(preapproval('p-1', BOB));
      const v1 = {
        choiceArguments: {
          ...v2TransferRequest('h-1', basic(BOB), [ALICE]).choiceArguments,
          expectedAdmin: ADMIN,
          transfer: {
            ...v2TransferRequest('h-1', basic(BOB), [ALICE]).choiceArguments.transfer,
            sender: ALICE,
            receiver: BOB,
          },
        },
      };
      for (const result of [await send(r), await r.transferFactory('v1', v1, true)]) {
        assert.equal(result.factoryId, 'rules-1');
        assert.equal(result.transferKind, 'direct');
        assert.deepEqual(result.choiceContext, {
          choiceContextData: {
            values: { 'nft-profile-reference/preapproval': { tag: 'AV_ContractId', value: 'p-1' } },
          },
          disclosedContracts: [rules('rules-1'), preapproval('p-1', BOB)].map((contract) => disclose(contract, true)),
        });
      }
    });

    it('reads the accounts of a V1 transfer from its metadata, as the ledger does', async () => {
      const { choiceArguments } = v2TransferRequest('h-1', basic(BOB), [ALICE]);
      const v1 = (receiver: string, values: Record<string, unknown>) => ({
        choiceArguments: {
          ...choiceArguments,
          expectedAdmin: ADMIN,
          transfer: { ...choiceArguments.transfer, sender: ALICE, receiver, meta: { values } },
        },
      });
      const savings: Account = { owner: BOB, provider: OPERATOR, id: 'savings' };
      const inSavings = { 'cip-112/receiver.provider': OPERATOR, 'cip-112/receiver.id': 'savings' };
      const r = withPreapprovals(preapproval('p-basic', BOB), preapproval('p-savings', BOB, { account: savings }));
      const named = async (values: Record<string, unknown>) =>
        (await r.transferFactory('v1', v1(BOB, values), true)).choiceContext.choiceContextData.values[
          'nft-profile-reference/preapproval'
        ]?.value;
      assert.equal(await named({}), 'p-basic');
      assert.equal(await named(inSavings), 'p-savings');
      assert.equal(await named({ 'cip-112/receiver.id': 'savings' }), undefined);
      // `partyFromText` reads a text that is no party as none.
      assert.equal(await named({ 'cip-112/receiver.provider': 'no/party' }), 'p-basic');
      await rejects(r.transferFactory('v1', v1(BOB, { 'cip-112/receiver.id': 7 }), true), 400);
      // The item is in the sender's basic account.
      await rejects(r.transferFactory('v1', v1(BOB, { 'cip-112/sender.id': 'savings' }), true), 400);
      const burn = await r.transferFactory('v1', v1(NO_OWNER_V1, { 'cip-112/receiver.id': 'cip-112/burn' }), true);
      assert.equal(burn.transferKind, 'direct');
      assert.deepEqual(burn.choiceContext.choiceContextData, { values: {} });
      await rejects(r.transferFactory('v1', v1(NO_OWNER_V1, {}), true), 400);
      // Only the exact constant means no owner: a party that shares its hint is an ordinary receiver.
      const ordinary = await r.transferFactory('v1', v1('cip-112_no-owner::fixture', {}), true);
      assert.equal(ordinary.transferKind, 'offer');
      // The ledger completes a transfer between two accounts of the sender at once, but not one that a provider must accept.
      const own = await r.transferFactory('v1', v1(ALICE, { 'cip-112/receiver.id': 'savings' }), true);
      assert.equal(own.transferKind, 'self');
      const ownSavings: Account = { owner: ALICE, provider: null, id: 'savings' };
      const ownV2 = await r.transferFactory('v2', v2TransferRequest('h-1', ownSavings, [ALICE]), true);
      assert.equal(ownV2.transferKind, 'self');
      const provided = { 'cip-112/receiver.id': 'savings', 'cip-112/receiver.provider': OPERATOR };
      assert.equal((await r.transferFactory('v1', v1(ALICE, provided), true)).transferKind, 'offer');
      // The sender alone cannot act for an account with a provider, whatever the receiver.
      const custodied: Account = { owner: ALICE, provider: OPERATOR, id: '' };
      const inCustody = holding('h-1', ALICE, 'posters', '1', TRANSFERABLE);
      inCustody.payload.holding.account = custodied;
      const c = registry(new FakeLedger([rules('rules-1'), inCustody]));
      for (const receiver of [ALICE, BOB]) {
        await rejects(c.transferFactory('v1', v1(receiver, { 'cip-112/sender.provider': OPERATOR }), true), 400);
      }
      const viaV2 = v2TransferRequest('h-1', basic(BOB), [ALICE, OPERATOR]);
      viaV2.choiceArguments.transfer.sender = custodied;
      assert.equal((await c.transferFactory('v2', viaV2, true)).transferKind, 'offer');
    });

    it('answers with an offer when the pre-approval does not cover the transfer', async () => {
      // The registry's clock is 12:00:00.
      const limits: Record<string, Partial<NftPreapproval>> = {
        'mints only': { coversTransfers: false },
        'another collection': { collectionIds: ['certificates'] },
        'other operators': { operators: [] },
        'another account of the owner': { account: { ...basic(BOB), id: 'custody-1' } },
        'another receiver': { account: basic(ALICE) },
        'another registry': { admin: OTHER_ADMIN },
        expired: { expiresAt: '2026-11-15T11:00:00Z' },
        'about to expire': { expiresAt: '2026-11-15T12:00:30Z' },
      };
      for (const [label, limit] of Object.entries(limits)) {
        const result = await send(withPreapprovals(preapproval('p-1', BOB, limit)));
        assert.equal(result.transferKind, 'offer', label);
        assert.deepEqual(result.choiceContext.choiceContextData, { values: {} }, label);
        assert.equal(result.choiceContext.disclosedContracts.length, 1, label);
      }
    });

    it('finds one within its limits, with absent fields read as null, and prefers the one valid longest', async () => {
      const named = async (r: Registry) => {
        const { choiceContextData } = (await send(r)).choiceContext;
        return choiceContextData.values['nft-profile-reference/preapproval']?.value;
      };
      const exact = { operators: [OPERATOR], collectionIds: ['posters'], expiresAt: '2026-11-15T12:05:00Z' };
      assert.equal(await named(withPreapprovals(preapproval('p-exact', BOB, exact))), 'p-exact');
      const later = preapproval('p-later', BOB, { expiresAt: '2026-11-16T00:00:00Z' });
      assert.equal(await named(withPreapprovals(preapproval('p-exact', BOB, exact), later)), 'p-later');
      const sparse = preapproval('p-sparse', BOB);
      for (const field of ['operators', 'collectionIds', 'expiresAt'] as const) {
        delete (sparse.payload as Partial<NftPreapproval>)[field];
      }
      assert.equal(await named(withPreapprovals(sparse, later)), 'p-sparse');
    });

    it('uses none for a burn or when the receiver acts', async () => {
      const r = withPreapprovals(preapproval('p-1', BOB));
      for (const [receiver, actors] of [
        [BURN_ACCOUNT, [ALICE]],
        [basic(BOB), [ALICE, BOB]],
      ] as const) {
        const result = await r.transferFactory('v2', v2TransferRequest('h-1', receiver, [...actors]), true);
        assert.equal(result.transferKind, 'direct');
        assert.deepEqual(result.choiceContext.choiceContextData, { values: {} });
      }
    });

    it('answers with an offer when the ledger does not return the pre-approvals', async (t) => {
      const logged = t.mock.method(console, 'error', () => undefined);
      class LimitedLedger extends FakeLedger {
        override async activeContracts(templateRef: string): Promise<ActiveContract[]> {
          if (templateRef.endsWith(':NftPreapproval')) throw new LedgerError('active-contracts: HTTP 413', 413);
          return super.activeContracts(templateRef);
        }
      }
      const result = await send(registry(new LimitedLedger(ledger().contracts)));
      assert.equal(result.transferKind, 'offer');
      assert.equal(logged.mock.callCount(), 1);
    });

    it('answers with an offer when reading the pre-approvals takes too long', async (t) => {
      t.mock.method(console, 'error', () => undefined);
      const timer = t.mock.method(AbortSignal, 'timeout', () => AbortSignal.abort());
      class SlowLedger extends FakeLedger {
        override async activeContracts(
          templateRef: string,
          options?: ActiveContractsOptions
        ): Promise<ActiveContract[]> {
          if (options?.signal?.aborted) throw new LedgerError('active-contracts-page: aborted');
          return super.activeContracts(templateRef);
        }
      }
      const result = await send(registry(new SlowLedger([...ledger().contracts, preapproval('p-1', BOB)])));
      assert.equal(result.transferKind, 'offer');
      assert.deepEqual(
        timer.mock.calls.map((call) => call.arguments),
        [[5_000]]
      );
    });
  });

  it('refuses a soulbound transfer, a self-transfer, a foreign admin and an unknown holding', async () => {
    const r = registry(ledger());
    await rejects(r.transferFactory('v2', v2TransferRequest('h-cert', basic(BOB), [ALICE]), true), 400);
    await rejects(r.transferFactory('v2', v2TransferRequest('h-1', basic(ALICE), [ALICE]), true), 400);
    await rejects(r.transferFactory('v2', v2TransferRequest('h-1', basic(BOB), [ALICE], OTHER_ADMIN), true), 400);
    await rejects(r.transferFactory('v2', v2TransferRequest('missing', basic(BOB), [ALICE]), true), 400);
    await rejects(r.transferFactory('v2', { choiceArguments: 'nope' }, true), 400);
    await rejects(r.transferFactory('v2', undefined, true), 400);
  });

  it('refuses a burn when the rules accept none, and a special account that is not the burn account', async () => {
    const refusing = new FakeLedger([
      { ...rules('rules-1'), payload: { ...rules('rules-1').payload, burnsAccepted: false } },
      holding('h-cert', ALICE, 'certificates', 'c1', SOULBOUND),
    ]);
    await rejects(
      registry(refusing).transferFactory('v2', v2TransferRequest('h-cert', BURN_ACCOUNT, [ALICE]), true),
      400,
      'choiceArguments.transfer.receiver: this registry does not accept burns'
    );
    const r = registry(ledger());
    for (const receiver of [
      MINT_ACCOUNT,
      { owner: null, provider: null, id: 'anything' },
      { ...BURN_ACCOUNT, provider: BOB },
    ]) {
      for (const input of ['h-1', 'h-cert']) {
        await rejects(
          r.transferFactory('v2', v2TransferRequest(input, receiver, [ALICE]), true),
          400,
          'choiceArguments.transfer.receiver: must be a regular account or the burn account'
        );
      }
    }
  });

  it('refuses a holding of another instrument or of another account than the sender’s', async () => {
    const message =
      "choiceArguments.transfer.inputHoldingCids: the holding is not of the transfer's instrument and sender account";
    const r = registry(ledger());
    const otherItem = v2TransferRequest('h-1', basic(BOB), [ALICE]);
    otherItem.choiceArguments.transfer.instrumentId.id = instrumentIdText('certificates', 'c1');
    await rejects(r.transferFactory('v2', otherItem, true), 400, message);
    for (const sender of [basic(BOB), { ...basic(ALICE), id: 'custody-1' }, { ...basic(ALICE), provider: BOB }]) {
      const otherSender = v2TransferRequest('h-1', basic(BOB), [ALICE]);
      otherSender.choiceArguments.transfer.sender = sender;
      await rejects(r.transferFactory('v2', otherSender, true), 400, message);
    }
  });

  it('refuses a locked holding, and leaves a lock that has expired or is about to expire to the ledger', async () => {
    const lockedUntil = (expiresAt: string | null | undefined) => {
      const locked = holding('h-1', ALICE, 'posters', '1', TRANSFERABLE, { locked: true });
      const { lock } = locked.payload.holding;
      assert.ok(lock !== null);
      if (expiresAt === undefined) delete (lock as Partial<typeof lock>).expiresAt;
      else lock.expiresAt = expiresAt;
      return registry(new FakeLedger([rules('rules-1'), locked])).transferFactory(
        'v2',
        v2TransferRequest('h-1', basic(BOB), [ALICE]),
        true
      );
    };
    // The registry's clock is 12:00:00.
    for (const expiresAt of [null, undefined, '2026-11-15T12:05:00Z']) {
      await rejects(lockedUntil(expiresAt), 400, 'choiceArguments.transfer.inputHoldingCids: the holding is locked');
    }
    for (const expiresAt of ['2026-11-15T11:00:00Z', '2026-11-15T12:00:30Z']) {
      assert.equal((await lockedUntil(expiresAt)).factoryId, 'rules-1', expiresAt);
    }
  });

  it('reads an absent optional field as null, in the request and in the item', async () => {
    const item = holding('h-1', ALICE, 'posters', '1', TRANSFERABLE);
    const stored = item.payload.holding as { lock?: unknown; account: { provider?: unknown } };
    delete stored.lock;
    delete stored.account.provider;
    const r = registry(new FakeLedger([rules('rules-1'), item]));
    const send = (receiver: object) => {
      const request = v2TransferRequest('h-1', receiver as Account, [ALICE]);
      request.choiceArguments.transfer.sender = { owner: ALICE, id: '' } as Account;
      return r.transferFactory('v2', request, true);
    };
    assert.equal((await send({ id: 'cip-112/burn' })).transferKind, 'direct');
    assert.equal((await send({ owner: BOB, id: '' })).transferKind, 'offer');
    await rejects(send({ owner: ALICE, id: '' }), 400);
    await rejects(
      send({ owner: BOB }),
      400,
      'choiceArguments.transfer.receiver: must be an account (owner, provider, id)'
    );
  });

  it('serves V1 requests, which name parties and the expected admin', async () => {
    const request = (expectedAdmin: string) => ({
      choiceArguments: {
        expectedAdmin,
        transfer: {
          sender: ALICE,
          receiver: BOB,
          amount: '1.0',
          instrumentId: { admin: ADMIN, id: instrumentIdText('posters', '1') },
          requestedAt: '2026-11-15T00:00:00Z',
          executeBefore: '2026-11-16T00:00:00Z',
          inputHoldingCids: ['h-1'],
          meta: { values: {} },
        },
        extraArgs: { context: { values: {} }, meta: { values: {} } },
      },
    });
    const result = await registry(ledger()).transferFactory('v1', request(ADMIN), true);
    assert.equal(result.transferKind, 'offer');
    assert.equal(result.factoryId, 'rules-1');
    await rejects(registry(ledger()).transferFactory('v1', request(OTHER_ADMIN), true), 400);
  });
});

function allocation(
  contractId: string,
  lockedHolding: string | null,
  allocatedItem: string | null,
  operators = [OPERATOR],
  instrumentId = instrumentIdText('posters', '1')
) {
  return contract<NftAllocation>('NftAllocation', contractId, {
    admin: ADMIN,
    operators,
    allocation: { transferLegSides: [{ instrumentId }] },
    lockedHolding,
    allocatedItem,
  });
}

function allocatedItem(contractId: string) {
  return contract('NftAllocatedItem', contractId, { admin: ADMIN, operators: [OPERATOR] });
}

describe('allocations', () => {
  const ledger = (): FakeLedger =>
    new FakeLedger([
      rules('rules-1'),
      holding('h-locked', ALICE, 'posters', '1', TRANSFERABLE, { locked: true }),
      holding('h-free', ALICE, 'posters', '2', TRANSFERABLE),
      holding('h-cert', ALICE, 'certificates', 'c1', SOULBOUND),
      allocatedItem('item-1'),
      allocation('alloc-send', 'h-locked', 'item-1'),
      allocation('alloc-receive', null, null),
    ]);

  const allocationRequest = (
    inputHoldingCids: string[],
    legs: string[] = [instrumentIdText('posters', '2')],
    admin = ADMIN
  ) => ({
    choiceArguments: {
      allocation: { admin, transferLegSides: legs.map((instrumentId) => ({ instrumentId })) },
      inputHoldingCids,
    },
  });

  it('allocation factory: the rules, no context', async () => {
    const result = await registry(ledger()).allocationFactory(allocationRequest(['h-free']), true);
    assert.equal(result.factoryId, 'rules-1');
    assert.deepEqual(result.choiceContext, {
      choiceContextData: { values: {} },
      disclosedContracts: [
        {
          templateId: result.choiceContext.disclosedContracts[0]?.templateId,
          contractId: 'rules-1',
          createdEventBlob: 'blob-of-rules-1',
          synchronizerId: 'global-domain::fixture',
        },
      ],
    });
    assert.equal((await registry(ledger()).allocationFactory(allocationRequest([]), true)).factoryId, 'rules-1');
    await rejects(
      registry(ledger()).allocationFactory(
        allocationRequest(['h-cert'], [instrumentIdText('certificates', 'c1')]),
        true
      ),
      400
    );
    await rejects(
      registry(ledger()).allocationFactory(allocationRequest(['h-free'], undefined, OTHER_ADMIN), true),
      400
    );
  });

  it('allocation factory: refuses an input holding whose instrument no leg names', async () => {
    await rejects(
      registry(ledger()).allocationFactory(allocationRequest(['h-free'], [instrumentIdText('posters', '1')]), true),
      400,
      "choiceArguments.inputHoldingCids: the holding is not a sent instrument in the authorizer's account"
    );
  });

  it('allocation factory: takes several items, and refuses more holdings than items or a soulbound one', async () => {
    const items = new FakeLedger([
      rules('rules-1'),
      holding('h-1', ALICE, 'posters', '1', TRANSFERABLE),
      holding('h-2', ALICE, 'posters', '2', TRANSFERABLE),
      holding('h-cert', ALICE, 'certificates', 'c1', SOULBOUND),
    ]);
    const legs = [instrumentIdText('posters', '1'), instrumentIdText('posters', '2')];
    const result = await registry(items).allocationFactory(allocationRequest(['h-1', 'h-2'], legs), true);
    assert.equal(result.factoryId, 'rules-1');
    await rejects(registry(items).allocationFactory(allocationRequest(['h-1', 'h-2', 'h-1'], legs), true), 400);
    await rejects(
      registry(items).allocationFactory(
        allocationRequest(['h-1', 'h-cert'], [...legs, instrumentIdText('certificates', 'c1')]),
        true
      ),
      400
    );
  });

  it('discloses every item of an allocation that sends several', async () => {
    const several = allocation('alloc-several', 'h-1', 'item-1');
    several.payload.furtherItems = [{ lockedHolding: 'h-2', allocatedItem: 'item-2' }];
    const items = new FakeLedger([
      rules('rules-1'),
      holding('h-1', ALICE, 'posters', '1', TRANSFERABLE, { locked: true }),
      holding('h-2', ALICE, 'posters', '2', TRANSFERABLE, { locked: true }),
      allocatedItem('item-1'),
      allocatedItem('item-2'),
      several,
    ]);
    const context = await registry(items).allocationContext('alloc-several', true);
    assert.deepEqual(
      context.disclosedContracts.map((disclosed) => disclosed.contractId),
      ['rules-1', 'h-1', 'item-1', 'h-2', 'item-2']
    );
  });

  it('serves a receipt allocation whose empty optional fields the ledger left out', async () => {
    const receipt = allocation('alloc-bare', null, null);
    delete (receipt.payload as Partial<NftAllocation>).lockedHolding;
    delete (receipt.payload as Partial<NftAllocation>).allocatedItem;
    const bare = new FakeLedger([rules('rules-1'), receipt]);
    const context = await registry(bare).allocationContext('alloc-bare', true);
    assert.deepEqual(
      context.disclosedContracts.map((disclosed) => disclosed.contractId),
      ['rules-1']
    );
    assert.equal(bare.queries.includes(undefined as unknown as string), false);
  });

  it('allocation factory: discloses the rules only for legs that name items of this registry', async () => {
    const message = 'choiceArguments.allocation.transferLegSides: must name items of this registry';
    // The admin party alone, which /registry/metadata/v1/info publishes, is not enough.
    await rejects(
      registry(ledger()).allocationFactory(
        { choiceArguments: { allocation: { admin: ADMIN }, inputHoldingCids: [] } },
        true
      ),
      400,
      'choiceArguments.allocation.transferLegSides: must be a non-empty list of legs'
    );
    await rejects(registry(ledger()).allocationFactory(allocationRequest([], []), true), 400);
    for (const legs of [
      [instrumentIdText('posters', 'unknown')],
      ['not-an-nft-id'],
      [instrumentIdText('posters', '2'), instrumentIdText('posters', 'unknown')],
    ]) {
      await rejects(registry(ledger()).allocationFactory(allocationRequest([], legs), true), 400, message);
    }
    // The receipt allocation of an existing item is served; the same item in a withheld collection is not.
    const receipt = allocationRequest([], [instrumentIdText('posters', '2')]);
    assert.equal((await registry(ledger()).allocationFactory(receipt, true)).factoryId, 'rules-1');
    await rejects(registry(ledger(), { withheld: ['posters'] }).allocationFactory(receipt, true), 400, message);
  });

  it('settlement factory: discloses the rules, the locked holdings and the allocated items, with no context', async () => {
    const result = await registry(ledger()).settlementFactory(
      {
        choiceArguments: {
          allocations: [
            { allocationCid: 'alloc-send', extraTransferLegSides: [], nextIterationFunding: null },
            { allocationCid: 'alloc-receive', extraTransferLegSides: [], nextIterationFunding: null },
          ],
        },
      },
      true
    );
    assert.equal(result.factoryId, 'rules-1');
    assert.deepEqual(result.choiceContext.choiceContextData, { values: {} });
    assert.deepEqual(
      result.choiceContext.disclosedContracts.map((disclosed) => disclosed.contractId),
      ['rules-1', 'h-locked', 'item-1']
    );
  });

  it('settlement factory: refuses an allocation that is not this registry’s', async () => {
    await rejects(
      registry(ledger()).settlementFactory({ choiceArguments: { allocations: [{ allocationCid: 'h-free' }] } }, true),
      400
    );
    await rejects(registry(ledger()).settlementFactory({ choiceArguments: { allocations: [] } }, true), 400);
  });

  it('withdraw and cancel contexts: the rules key, the rules, the locked holding and the allocated item', async () => {
    const context = await registry(ledger()).allocationContext('alloc-send', true);
    assert.equal(context.choiceContextData.values[RULES_CONTEXT_KEY]?.value, 'rules-1');
    assert.deepEqual(
      context.disclosedContracts.map((disclosed) => disclosed.contractId),
      ['rules-1', 'h-locked', 'item-1']
    );
    const receipt = await registry(ledger()).allocationContext('alloc-receive', true);
    assert.deepEqual(
      receipt.disclosedContracts.map((disclosed) => disclosed.contractId),
      ['rules-1']
    );
    await rejects(registry(ledger()).allocationContext('missing', true), 404, 'allocation not found');
  });
});

describe('after a change of operators', () => {
  const NEW_OPERATOR = 'new-operator::fixture';
  const item = instrumentIdText('posters', '1');
  /** Everything but the rules still has the old operator. */
  const ledger = (...current: ReturnType<typeof rules>[]): FakeLedger =>
    new FakeLedger([
      ...current,
      holding('h-free', ALICE, 'posters', '1', TRANSFERABLE),
      holding('h-locked', ALICE, 'posters', '2', TRANSFERABLE, { locked: true }),
      pendingTransfer('ti-1', ALICE, BOB, instrumentIdText('posters', '2'), 'h-locked'),
      mintOffer('offer-1', BOB, 'posters', '3', TRANSFERABLE),
      allocatedItem('item-1'),
      allocation('alloc-send', 'h-locked', 'item-1'),
    ]);
  const replaced = () => ledger(rules('rules-new', [NEW_OPERATOR]));
  const allocate = (inputHoldingCids: string[]) => ({
    choiceArguments: { allocation: { admin: ADMIN, transferLegSides: [{ instrumentId: item }] }, inputHoldingCids },
  });
  const settle = { choiceArguments: { allocations: [{ allocationCid: 'alloc-send' }] } };
  const rulesOf = (context: { choiceContextData: { values: Record<string, { value: string }> } }) =>
    context.choiceContextData.values[RULES_CONTEXT_KEY]?.value;

  it('serves the contexts of open transfers, mint offers and allocations with the new rules', async () => {
    const r = registry(replaced());
    for (const [context, disclosed] of [
      [await r.transferInstructionContext('ti-1', true), ['rules-new', 'h-locked']],
      [await r.transferInstructionContext('offer-1', true), ['rules-new']],
      [await r.allocationContext('alloc-send', true), ['rules-new', 'h-locked', 'item-1']],
    ] as const) {
      assert.equal(rulesOf(context), 'rules-new');
      assert.deepEqual(
        context.disclosedContracts.map((contract) => contract.contractId),
        disclosed
      );
    }
  });

  it('refuses the factories the ledger would refuse, and says why', async () => {
    const r = registry(replaced());
    await rejects(
      r.transferFactory('v2', v2TransferRequest('h-free', basic(BOB), [ALICE]), true),
      400,
      "choiceArguments.transfer.inputHoldingCids: the holding's operators differ from the registry's; the registry has not moved the item to its current operators"
    );
    await rejects(
      r.allocationFactory(allocate(['h-free']), true),
      400,
      "choiceArguments.inputHoldingCids: the holding's operators differ from the registry's; the registry has not moved the item to its current operators"
    );
    await rejects(
      r.settlementFactory(settle, true),
      400,
      "choiceArguments.allocations: the allocations' operators differ from the registry's; withdraw or cancel them and allocate again"
    );
  });

  it('serves a receipt allocation, also while the configured operators are the old ones', async () => {
    for (const operators of [undefined, [OPERATOR], [NEW_OPERATOR]]) {
      const r = registry(replaced(), operators && { operators });
      assert.equal((await r.allocationFactory(allocate([]), true)).factoryId, 'rules-new');
    }
  });

  it('with two rules contracts prefers the matching one, then the configured one, and else answers 409', async () => {
    const other = rules('rules-other', ['other-operator::fixture']);
    const matching = registry(ledger(rules('rules-old'), other), { operators: ['other-operator::fixture'] });
    assert.equal(rulesOf(await matching.transferInstructionContext('ti-1', true)), 'rules-old');
    assert.equal((await matching.allocationFactory(allocate([]), true)).factoryId, 'rules-other');
    assert.equal((await matching.allocationFactory(allocate(['h-free']), true)).factoryId, 'rules-old');

    const two = () => ledger(rules('rules-new', [NEW_OPERATOR]), other);
    const configured = registry(two(), { operators: [NEW_OPERATOR] });
    assert.equal(rulesOf(await configured.transferInstructionContext('ti-1', true)), 'rules-new');
    assert.equal(rulesOf(await configured.allocationContext('alloc-send', true)), 'rules-new');
    for (const operators of [undefined, [OPERATOR]]) {
      const r = registry(two(), operators && { operators });
      await rejects(r.transferInstructionContext('ti-1', true), 409);
      await rejects(r.allocationContext('alloc-send', true), 409);
      await rejects(r.allocationFactory(allocate([]), true), 409);
      await rejects(r.settlementFactory(settle, true), 400);
    }
  });

  it('answers 404 on every route when the registry has no rules', async () => {
    const r = registry(ledger());
    for (const answer of [
      r.transferInstructionContext('ti-1', true),
      r.allocationContext('alloc-send', true),
      r.transferFactory('v2', v2TransferRequest('h-free', basic(BOB), [ALICE]), true),
      r.allocationFactory(allocate(['h-free']), true),
      r.allocationFactory(allocate([]), true),
      r.settlementFactory(settle, true),
    ]) {
      await rejects(answer, 404, 'the registry has no NftRules contract');
    }
  });
});

describe('the cost of one request', () => {
  const settlement = (ids: string[]) => ({
    choiceArguments: { allocations: ids.map((allocationCid) => ({ allocationCid })) },
  });
  const ids = (count: number) => Array.from({ length: count }, (_, index) => `alloc-${index}`);

  /** Counts the contract reads, and how many run at the same time. */
  class CountingLedger extends FakeLedger {
    started = 0;
    running = 0;
    most = 0;
    override async contract(contractId: string) {
      this.started += 1;
      this.running += 1;
      this.most = Math.max(this.most, this.running);
      await new Promise((resolve) => setImmediate(resolve));
      this.running -= 1;
      return super.contract(contractId);
    }
  }

  it('settles at most 100 allocations, each named once, and refuses more before any ledger read', async () => {
    const ledger = new CountingLedger([
      rules('rules-1'),
      ...ids(101).map((id) => allocation(id, `h-${id}`, `i-${id}`)),
    ]);
    const r = registry(ledger);
    await rejects(
      r.settlementFactory(settlement(ids(101)), true),
      400,
      'choiceArguments.allocations: must name at most 100 allocations'
    );
    await rejects(
      r.settlementFactory(settlement(['alloc-1', 'alloc-1']), true),
      400,
      'choiceArguments.allocations: must not name an allocation twice'
    );
    assert.deepEqual(ledger.queries, []);
    assert.equal((await r.settlementFactory(settlement(ids(100)), true)).factoryId, 'rules-1');
    assert.equal(ledger.most, 10);
  });

  it('settles at most 100 sent items, and refuses more before it reads them', async () => {
    const ledgerWith = (itemsPerAllocation: number) => {
      const several = ids(4).map((id) => {
        const sending = allocation(id, `h-${id}`, `i-${id}`);
        sending.payload.furtherItems = ids(itemsPerAllocation - 1).map((item) => ({
          lockedHolding: `h-${id}-${item}`,
          allocatedItem: `i-${id}-${item}`,
        }));
        return sending;
      });
      return new CountingLedger([rules('rules-1'), ...several]);
    };
    const request = settlement(ids(4));
    assert.equal((await registry(ledgerWith(25)).settlementFactory(request, true)).factoryId, 'rules-1');
    const ledger = ledgerWith(26);
    await rejects(
      registry(ledger).settlementFactory(request, true),
      400,
      'choiceArguments.allocations: must send at most 100 items'
    );
    assert.equal(ledger.started, 4);
  });

  it('stops reading allocations soon after the first unknown one', async () => {
    const ledger = new CountingLedger([rules('rules-1')]);
    await rejects(registry(ledger).settlementFactory(settlement(ids(100)), true), 400);
    while (ledger.running > 0) await new Promise((resolve) => setImmediate(resolve));
    assert.equal(ledger.started, 10);
  });

  it('allocates at most 100 items, and refuses more before any ledger read', async () => {
    const ledger = new FakeLedger([rules('rules-1')]);
    const transferLegSides = ids(101).map((id) => ({ instrumentId: instrumentIdText('posters', id) }));
    await rejects(
      registry(ledger).allocationFactory(
        { choiceArguments: { allocation: { admin: ADMIN, transferLegSides }, inputHoldingCids: [] } },
        true
      ),
      400,
      'choiceArguments.allocation.transferLegSides: must name at most 100 items'
    );
    assert.deepEqual(ledger.queries, []);
  });
});

describe('undeclaredCollections', () => {
  it('names the configured collections that no rules contract declares', async () => {
    const declaring = rules('rules-1');
    declaring.payload.collections = [['Acme, Inc', 'NftUniqueness_Policy']];
    const r = registry(new FakeLedger([declaring]));
    assert.deepEqual(await r.undeclaredCollections(['Acme', 'Acme, Inc', 'Inc']), ['Acme', 'Inc']);
  });
});

describe('withheld collections', () => {
  const sealed = instrumentIdText('sealed', 'x');
  const ledger = (): FakeLedger =>
    new FakeLedger([
      rules('rules-1'),
      holding('h-sealed', ALICE, 'sealed', 'x', TRANSFERABLE),
      holding('h-sealed-locked', ALICE, 'sealed', 'y', TRANSFERABLE, { locked: true }),
      pendingTransfer('ti-sealed', ALICE, BOB, instrumentIdText('sealed', 'y'), 'h-sealed-locked'),
      mintOffer('offer-sealed', BOB, 'sealed', 'z', TRANSFERABLE),
      allocatedItem('item-sealed'),
      allocation('alloc-sealed', 'h-sealed-locked', 'item-sealed', [OPERATOR], instrumentIdText('sealed', 'y')),
    ]);
  const withheld = () => registry(ledger(), { withheld: ['sealed'] });

  it('answers the transfer-instruction and allocation contexts as for a missing contract', async () => {
    for (const id of ['ti-sealed', 'offer-sealed']) {
      await rejects(withheld().transferInstructionContext(id, false), 404, 'transfer instruction not found');
    }
    await rejects(withheld().allocationContext('alloc-sealed', false), 404, 'allocation not found');
    // The same contracts are served when the collection is not withheld.
    assert.equal((await registry(ledger()).transferInstructionContext('ti-sealed', true)).disclosedContracts.length, 2);
    assert.equal((await registry(ledger()).allocationContext('alloc-sealed', true)).disclosedContracts.length, 3);
  });

  it('refuses a withheld item as input of the transfer and allocation factories, and a withheld allocation', async () => {
    const transfer = v2TransferRequest('h-sealed', basic(BOB), [ALICE]);
    transfer.choiceArguments.transfer.instrumentId.id = sealed;
    await rejects(
      withheld().transferFactory('v2', transfer, true),
      400,
      'choiceArguments.transfer.inputHoldingCids: is not an active item of this registry'
    );
    await rejects(
      withheld().allocationFactory(
        {
          choiceArguments: {
            allocation: { admin: ADMIN, transferLegSides: [{ instrumentId: sealed }] },
            inputHoldingCids: ['h-sealed'],
          },
        },
        true
      ),
      400,
      'choiceArguments.allocation.transferLegSides: must name items of this registry'
    );
    await rejects(
      withheld().settlementFactory({ choiceArguments: { allocations: [{ allocationCid: 'alloc-sealed' }] } }, true),
      400,
      'choiceArguments.allocations: alloc-sealed is not an active allocation of this registry'
    );
  });
});

describe('listing every collection', () => {
  it('lists every collection but the withheld ones, those declared later included', async () => {
    const ledger = populatedLedger();
    const r = registry(ledger, { listed: ['*'], withheld: ['sealed'] });
    const collections = async () =>
      new Set((await r.listInstruments(200, undefined)).instruments.map((instrument) => instrument.symbol));
    assert.deepEqual(await collections(), new Set(['certificates', 'posters']));
    ledger.contracts.push(holding('h-ticket', ALICE, 'tickets', '1', TRANSFERABLE));
    assert.deepEqual(await collections(), new Set(['certificates', 'posters', 'tickets']));
  });
});

describe('reading the items from the ledger', () => {
  const offered = instrumentIdText('posters', '7');

  /** A ledger on which BOB accepts the offer of `offered` just after the registry's first read. */
  class AcceptingLedger extends FakeLedger {
    readonly reads: { templateRef: string; options: ActiveContractsOptions | undefined }[] = [];

    constructor() {
      super([rules('rules-1'), mintOffer('offer', BOB, 'posters', '7', TRANSFERABLE)]);
    }

    override async activeContracts(templateRef: string, options?: ActiveContractsOptions) {
      this.reads.push({ templateRef, options });
      const result = await super.activeContracts(templateRef);
      if (this.reads.length === 1) {
        this.contracts.splice(1, 1, holding('h', BOB, 'posters', '7', TRANSFERABLE));
      }
      return result;
    }
  }

  it('finds an item whose offer is accepted between the two reads', async () => {
    assert.equal((await registry(new AcceptingLedger()).getInstrument(offered)).id, offered);
  });

  it('reads both templates at one ledger offset, without created-event blobs', async () => {
    const ledger = new (class extends AcceptingLedger {
      async ledgerEnd() {
        return 42;
      }
    })();
    await registry(ledger).getInstrument(offered);
    assert.deepEqual(
      ledger.reads.map((read) => read.options),
      [
        { includeBlobs: false, offset: 42 },
        { includeBlobs: false, offset: 42 },
      ]
    );
  });

  it('serves a pending transfer whose empty mintItem the ledger left out, and ignores fields it does not know', async () => {
    const id = instrumentIdText('posters', '1');
    const transfer = pendingTransfer('ti-1', ALICE, BOB, id, 'h-locked');
    delete (transfer.payload as Partial<typeof transfer.payload>).mintItem;
    Object.assign(transfer.payload, { item: { instrumentId: { admin: ADMIN, id }, meta: { values: {} } } });
    const locked = holding('h-locked', ALICE, 'posters', '1', TRANSFERABLE, { locked: true });
    const r = registry(new FakeLedger([rules('rules-1'), transfer, locked]));
    assert.equal((await r.getInstrument(id)).totalSupply, '1');
    assert.equal((await r.transferInstructionContext('ti-1', true)).disclosedContracts.length, 2);
  });

  it('shares scans between concurrent lookups, and never answers from a scan older than the lookup', async () => {
    const waiting: (() => void)[] = [];
    let scans = 0;
    const ledger = new (class extends FakeLedger {
      async ledgerEnd() {
        scans += 1;
        return scans;
      }
      override async activeContracts(templateRef: string) {
        const result = await super.activeContracts(templateRef);
        if (scans === 1) await new Promise<void>((resolve) => waiting.push(resolve));
        return result;
      }
    })([rules('rules-1'), holding('h-1', ALICE, 'posters', '1', TRANSFERABLE)]);
    const r = registry(ledger);
    const first = Promise.all([1, 2, 3].map(() => r.getInstrument(instrumentIdText('posters', '1'))));
    const release = async () => {
      while (waiting.length === 0) await new Promise((resolve) => setImmediate(resolve));
      waiting.shift()?.();
    };
    await release(); // the instructions; the holdings are read next, before the new item exists
    while (waiting.length === 0) await new Promise((resolve) => setImmediate(resolve));
    ledger.contracts.push(holding('h-2', ALICE, 'posters', '2', TRANSFERABLE));
    const later = Promise.all(Array.from({ length: 20 }, () => r.getInstrument(instrumentIdText('posters', '2'))));
    await release();
    assert.equal((await first).length, 3);
    assert.equal((await later).length, 20);
    assert.equal(scans, 2);
  });

  it('recovers after a failed scan', async () => {
    let failing = true;
    const ledger = new (class extends FakeLedger {
      override async activeContracts(templateRef: string) {
        if (failing) throw new Error('unavailable');
        return super.activeContracts(templateRef);
      }
    })([holding('h-1', ALICE, 'posters', '1', TRANSFERABLE)]);
    const r = registry(ledger);
    await assert.rejects(r.getInstrument(instrumentIdText('posters', '1')), /unavailable/);
    failing = false;
    assert.equal((await r.getInstrument(instrumentIdText('posters', '1'))).totalSupply, '1');
  });
});

describe('an index of the operator’s own (RegistryOptions.instruments)', () => {
  const entry = (collectionId: string, tokenId: string) =>
    instrumentOf(
      {
        instrumentId: { admin: ADMIN, id: instrumentIdText(collectionId, tokenId) },
        meta: { values: {} },
        nft: TRANSFERABLE,
      },
      true,
      NOW.toISOString()
    );

  class Index implements InstrumentSource {
    readonly entries = [entry('posters', '1'), entry('posters', '2'), entry('prints', '1'), entry('sealed', '1')];
    /** Whether `list` applies the query's listing policy, as it must. */
    correct = true;
    readonly lookups: string[] = [];
    readonly queries: InstrumentQuery[] = [];

    async get(id: string) {
      this.lookups.push(id);
      return this.entries.find((candidate) => candidate.id === id);
    }
    async list(query: InstrumentQuery) {
      this.queries.push(query);
      const { afterId, collections, withheld } = query;
      const wanted = ({ id, symbol }: Instrument) =>
        (afterId === undefined || id > afterId) &&
        (!this.correct || ((collections === 'all' || collections.has(symbol)) && !withheld.has(symbol)));
      return this.entries.filter(wanted).slice(0, query.limit);
    }
  }

  function indexed(index: Index, listed: string[]) {
    const ledger = new FakeLedger([rules('rules-1')]);
    const r = new Registry({
      ledger,
      adminParty: ADMIN,
      listedCollections: listed,
      withheldCollections: ['sealed'],
      instruments: index,
    });
    return { ledger, r };
  }

  it('answers lookups, listings and the allocation factory without reading the items from the ledger', async () => {
    const index = new Index();
    const { ledger, r } = indexed(index, ['*']);
    assert.equal((await r.getInstrument(instrumentIdText('prints', '1'))).symbol, 'prints');
    await rejects(r.getInstrument(instrumentIdText('prints', '9')), 404, INSTRUMENT_NOT_FOUND);
    const page1 = await r.listInstruments(2, undefined);
    assert.equal(page1.nextPageToken, instrumentIdText('posters', '2'));
    const page2 = await r.listInstruments(2, page1.nextPageToken);
    assert.deepEqual(page2, { instruments: [entry('prints', '1')] });
    assert.deepEqual(
      index.queries.map(({ afterId, limit, collections, withheld }) => [afterId, limit, collections, [...withheld]]),
      [
        [undefined, 3, 'all', ['sealed']],
        [instrumentIdText('posters', '2'), 3, 'all', ['sealed']],
      ]
    );
    const factory = await r.allocationFactory(
      {
        choiceArguments: {
          allocation: { admin: ADMIN, transferLegSides: [{ instrumentId: instrumentIdText('posters', '1') }] },
          inputHoldingCids: [],
        },
      },
      true
    );
    assert.equal(factory.factoryId, 'rules-1');
    assert.equal(
      ledger.queries.some((query) => query.endsWith('NftHolding')),
      false
    );
  });

  it('answers nothing private when the index ignores the listing policy', async () => {
    const index = new Index();
    const { r } = indexed(index, ['prints']);
    index.correct = false;
    await assert.rejects(r.listInstruments(200, undefined), /a collection the query does not name/);
    await rejects(r.getInstrument(instrumentIdText('sealed', '1')), 404, INSTRUMENT_NOT_FOUND);
  });

  it('looks a withheld item up as it does an unknown one, so that time and failures do not tell them apart', async () => {
    const index = new Index();
    const { r } = indexed(index, []);
    const ids = [instrumentIdText('sealed', '1'), instrumentIdText('prints', '9')];
    for (const id of ids) await rejects(r.getInstrument(id), 404, INSTRUMENT_NOT_FOUND);
    assert.deepEqual(index.lookups, ids);
    index.get = async () => {
      throw new Error('unavailable');
    };
    for (const id of ids) await assert.rejects(r.getInstrument(id), /unavailable/);
  });
});

describe('a renamed copy of the reference package', () => {
  const names = { packageName: 'AcmeArtNft', moduleName: 'Acme.Art' };
  const renamed = () =>
    new FakeLedger(
      [rules('rules-1'), holding('h-1', ALICE, 'posters', '1', TRANSFERABLE)].map((c) => ({
        ...c,
        packageName: names.packageName,
        templateId: c.templateId.replace('Nft.Profile.Reference', names.moduleName),
      }))
    );

  it('is served under its own package and module names, and not under the defaults', async () => {
    const ledger = renamed();
    const r = new Registry({ ledger, adminParty: ADMIN, ...names });
    assert.equal((await r.getInstrument(instrumentIdText('posters', '1'))).totalSupply, '1');
    const factory = await r.transferFactory('v2', v2TransferRequest('h-1', basic(BOB), [ALICE]), true);
    assert.equal(factory.factoryId, 'rules-1');
    assert.ok(ledger.queries.includes('#AcmeArtNft:Acme.Art:NftRules'));
    await rejects(registry(renamed()).getInstrument(instrumentIdText('posters', '1')), 404, INSTRUMENT_NOT_FOUND);
  });
});
