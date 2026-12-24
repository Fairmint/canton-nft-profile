// SPDX-License-Identifier: Apache-2.0

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';
import {
  canOfferTransfer,
  CREDENTIAL_INTERFACE_ID,
  credentialClaim,
  credentialViewOf,
  holderCanRevokeCredential,
  holdingCredentialOf,
  HOLDING_INTERFACE_ID,
  interfaceViewOf,
  isSoulbound,
  NFT_INTERFACE_ID,
  NFT_META_KEYS,
  NFT_OFFER_KEYS,
  nftContentOf,
  nftInstrumentIdText,
  nftMetaProblems,
  nftValidity,
  nftViewOf,
  parseNftInstrumentId,
  readCredentialView,
  readHoldingEvent,
  readItem,
  readNftContent,
  readNftOfferTerms,
  readNftView,
  readNftViewOf,
  renderNftMetadata,
  type LedgerHolding,
  type NftContent,
  type NftItem,
  type NftProfileHolding,
} from '../src/index.ts';

const REGISTRY = 'registry::test';
const ISSUER = 'issuer::test';
const ALICE = 'alice::test';
const OTHER = 'other::test';
const ID = 'cip-133/id:nft/posters/1';
const ITEM = { admin: REGISTRY, id: ID };
const META = { [NFT_META_KEYS.name]: 'Poster 1', [NFT_META_KEYS.image]: 'https://example.com/1.png' };
const SOULBOUND = {
  mode: 'NftMode_Soulbound',
  uniqueness: 'NftUniqueness_Policy',
  revocable: true,
  supersedes: null,
};
const TRANSFERABLE = { ...SOULBOUND, mode: 'NftMode_Transferable' };
const CREDENTIAL = {
  admin: REGISTRY,
  issuer: REGISTRY,
  holder: ALICE,
  claims: [{ subject: ID, property: 'example.com/class', value: 'A' }],
  validFrom: null,
  validUntil: null,
  createdAt: null,
  expiresAt: null,
  revokableBy: [[REGISTRY]],
  meta: { values: {} },
};
const NONE = { tag: 'None', value: {} };
const some = (value: unknown) => ({ tag: 'Some', value });

/** An interface id as the ledger reports it. */
const packageIdForm = (id: string, digit = 'f') => `${digit.repeat(64)}:${id.slice(id.indexOf(':') + 1)}`;

function holding(views: Record<string, unknown>, more: Partial<NftProfileHolding> = {}): NftProfileHolding {
  return {
    contractId: '00c',
    instrumentId: ITEM,
    owner: ALICE,
    amount: '1.0000000000',
    locked: false,
    meta: META,
    interfaceViews: views,
    ...more,
  };
}
const soulbound = holding({ [NFT_INTERFACE_ID]: SOULBOUND });
const transferable = holding({ [NFT_INTERFACE_ID]: TRANSFERABLE });
const ordinary = holding({}, { instrumentId: { admin: REGISTRY, id: 'USD' }, amount: '12.5' });

function itemOf(value: NftProfileHolding): NftItem {
  const reading = readItem(value);
  assert.equal(reading.status, 'item');
  return (reading as { item: NftItem }).item;
}

describe('interface ids', () => {
  test('name the packages in this repository', () => {
    for (const [dir, id] of [
      ['NftProfileApi', NFT_INTERFACE_ID],
      ['CredentialRecordApi', CREDENTIAL_INTERFACE_ID],
    ] as const) {
      const damlYaml = readFileSync(new URL(`../../${dir}/daml.yaml`, import.meta.url), 'utf8');
      assert.equal(id.slice(1, id.indexOf(':')), /^name: (.+)$/m.exec(damlYaml)?.[1]);
    }
  });
});

describe('readHoldingEvent', () => {
  const HOLDING_VIEW = {
    account: { owner: ALICE, provider: null, id: '' },
    instrumentId: ITEM,
    amount: '1.0000000000',
    lock: null,
    meta: { values: META },
  };
  const ok = { code: 0, message: '', details: [] };
  const view = (id: string, viewValue: unknown, viewStatus: unknown = ok) => ({
    interfaceId: packageIdForm(id),
    viewStatus,
    viewValue,
  });
  const event = (holdingView: unknown = HOLDING_VIEW, nft: unknown = TRANSFERABLE, more: object = {}) => ({
    contractId: '00c',
    templateId: 'pkg:Nft.Profile.Reference:NftHolding',
    signatories: [REGISTRY, ALICE],
    interfaceViews: [view(HOLDING_INTERFACE_ID, holdingView), view(NFT_INTERFACE_ID, nft)],
    ...more,
  });
  function read(value: unknown, now?: Date): LedgerHolding {
    const reading = readHoldingEvent(value, { now });
    assert.equal(reading.status, 'holding');
    return (reading as { holding: LedgerHolding }).holding;
  }

  test('reads an item from a created event', () => {
    const result = read(event());
    assert.equal(result.amount, '1.0000000000');
    assert.equal(result.provider, null);
    const item = itemOf(result);
    assert.equal(item.owner, ALICE);
    assert.equal(item.provider, null);
    assert.equal(item.content.name, 'Poster 1');
    assert.equal(item.transferable, true);
  });

  test('names the provider of an account, who must authorize a transfer too', () => {
    const { contractId, interfaceViews, instrumentId, owner, amount, locked } = read(event());
    const held = { contractId, interfaceViews, instrumentId, owner, amount, locked };
    assert.equal(itemOf({ ...held, provider: 'bank::1' }).provider, 'bank::1');
    assert.equal(itemOf(held).provider, undefined);
  });

  test('refuses a holding its registry did not sign', () => {
    assert.deepEqual(readHoldingEvent(event(undefined, undefined, { signatories: [ALICE, OTHER] })), {
      status: 'unsigned',
    });
    // Also when another field of the view does not read.
    const odd = { ...HOLDING_VIEW, instrumentId: { admin: REGISTRY, id: '' } };
    assert.deepEqual(readHoldingEvent(event(odd, undefined, { signatories: [OTHER] })), { status: 'unsigned' });
  });

  test('tells a contract without a Holding view from one that does not read', () => {
    assert.deepEqual(readHoldingEvent(event(undefined, undefined, { interfaceViews: [] })), { status: 'none' });
    assert.deepEqual(readHoldingEvent(event(undefined, undefined, { interfaceViews: undefined })), { status: 'none' });
    for (const bad of [
      null,
      [],
      event({ ...HOLDING_VIEW, account: null }),
      event({ ...HOLDING_VIEW, amount: 1 }),
      event({ ...HOLDING_VIEW, lock: 'x' }),
      event({ ...HOLDING_VIEW, lock: { expiresAt: 'soon' } }),
      event({ ...HOLDING_VIEW, instrumentId: { admin: REGISTRY } }),
      event(undefined, undefined, { signatories: undefined }),
      event(undefined, undefined, { signatories: [1] }),
      event(undefined, undefined, { interfaceViews: 'x' }),
      event(undefined, undefined, { interfaceViews: [{}] }),
      event(undefined, undefined, { interfaceViews: [view(HOLDING_INTERFACE_ID, HOLDING_VIEW, { code: 13 })] }),
    ]) {
      assert.deepEqual(readHoldingEvent(bad), { status: 'unreadable' });
    }
  });

  test('keeps a failed Nft view as unreadable, so no transfer is offered', () => {
    const failed = read({
      ...event(),
      interfaceViews: [
        view(HOLDING_INTERFACE_ID, HOLDING_VIEW),
        view(NFT_INTERFACE_ID, TRANSFERABLE, { code: 13, message: 'failed' }),
      ],
    });
    assert.deepEqual(readNftViewOf(failed), { status: 'unreadable' });
    assert.equal(canOfferTransfer(failed), false);
  });

  test('counts a lock until it has expired', () => {
    const locked = event({ ...HOLDING_VIEW, lock: { holders: [REGISTRY], expiresAt: '2026-01-02T00:00:00Z' } });
    assert.equal(read(locked).locked, true);
    assert.equal(read(locked, new Date('2026-01-01T00:00:00Z')).locked, true);
    assert.equal(read(locked, new Date('2026-01-03T00:00:00Z')).locked, false);
    const open = event({ ...HOLDING_VIEW, lock: { holders: [REGISTRY] } });
    assert.equal(read(open, new Date('2100-01-01T00:00:00Z')).locked, true);
  });

  test('counts a relative lock from the creation of the holding', () => {
    const createdAt = '2026-01-01T00:00:00.000000Z';
    const dayLater = { microseconds: '86400000000' };
    const locked = (lock: object, created: object = { createdAt }) =>
      event({ ...HOLDING_VIEW, lock: { holders: [REGISTRY], expiresAt: null, ...lock } }, undefined, created);
    const relative = locked({ expiresAfter: dayLater });
    assert.equal(read(relative).locked, true);
    assert.equal(read(relative, new Date('2026-01-01T23:59:59.999Z')).locked, true);
    assert.equal(read(relative, new Date('2026-01-02T00:00:00Z')).locked, false);
    // The earlier of the two deadlines counts.
    const later = locked({ expiresAfter: dayLater, expiresAt: '2026-01-05T00:00:00Z' });
    assert.equal(read(later, new Date('2026-01-03T00:00:00Z')).locked, false);
    const earlier = locked({ expiresAfter: dayLater, expiresAt: '2026-01-01T12:00:00Z' });
    assert.equal(read(earlier, new Date('2026-01-01T13:00:00Z')).locked, false);
    // Without a creation time nothing says when it expires.
    assert.equal(read(locked({ expiresAfter: dayLater }, {}), new Date('2100-01-01T00:00:00Z')).locked, true);
    for (const expiresAfter of ['1', {}, { microseconds: 'x' }, { microseconds: 1.5 }]) {
      assert.deepEqual(readHoldingEvent(locked({ expiresAfter })), { status: 'unreadable' });
    }
  });

  test('does not end a lock within its last millisecond', () => {
    const second = '2026-01-02T00:00:00';
    const locked = (lock: object, createdAt?: string) =>
      event({ ...HOLDING_VIEW, lock: { holders: [REGISTRY], ...lock } }, undefined, { createdAt });
    for (const value of [
      locked({ expiresAt: `${second}.000500Z` }),
      locked({ expiresAfter: { microseconds: '0' } }, `${second}.000500Z`),
      locked({ expiresAfter: { microseconds: '500' } }, `${second}.000Z`),
    ]) {
      assert.equal(read(value, new Date(`${second}.000Z`)).locked, true);
      assert.equal(read(value, new Date(`${second}.001Z`)).locked, false);
    }
    assert.equal(read(locked({ expiresAt: `${second}.000000Z` }), new Date(`${second}.000Z`)).locked, false);
  });

  test('reads an account of the registry, which has no owner', () => {
    const result = read(event({ ...HOLDING_VIEW, account: { id: 'cip-112/burn' } }));
    assert.equal(result.owner, null);
    assert.equal(result.accountId, 'cip-112/burn');
  });

  test('tells the accounts of one owner apart', () => {
    const vault = { ...HOLDING_VIEW, account: { owner: ALICE, provider: null, id: 'vault' } };
    assert.equal(read(event()).accountId, '');
    assert.equal(read(event(vault)).accountId, 'vault');
    // Two views of one contract that name different accounts do not agree.
    const other = { ...view(HOLDING_INTERFACE_ID, vault), interfaceId: packageIdForm(HOLDING_INTERFACE_ID, 'e') };
    const interfaceViews = [view(HOLDING_INTERFACE_ID, HOLDING_VIEW), other, view(NFT_INTERFACE_ID, TRANSFERABLE)];
    assert.equal(readHoldingEvent(event(undefined, undefined, { interfaceViews })).status, 'unreadable');
    const noId = { ...HOLDING_VIEW, account: { owner: ALICE, provider: null } };
    assert.equal(readHoldingEvent(event(noId)).status, 'unreadable');
  });

  test('does not read a Some without a value as None', () => {
    for (const malformed of [some(null), { tag: 'Some' }]) {
      assert.equal(readHoldingEvent(event({ ...HOLDING_VIEW, lock: malformed })).status, 'unreadable');
      assert.equal(readHoldingEvent(event(undefined, undefined, { interfaceViews: malformed })).status, 'unreadable');
      assert.equal(readNftView({ ...TRANSFERABLE, revocable: malformed }), undefined);
    }
  });
});

describe('instrument ids and metadata', () => {
  test('parses and renders instrument ids', () => {
    assert.equal(nftInstrumentIdText('posters', '1'), ID);
    assert.deepEqual(parseNftInstrumentId(ID), { collectionId: 'posters', tokenId: '1' });
    assert.deepEqual(parseNftInstrumentId('cip-133/id:nft/c/a/b'), { collectionId: 'c', tokenId: 'a/b' });
    for (const bad of ['cip-133/id:nft/c/', 'cip-133/id:nft//t', 'cip-133/id:nft/c', 'Amulet']) {
      assert.equal(parseNftInstrumentId(bad), null);
    }
    for (const [collection, token] of [
      ['a/b', '1'],
      ['', '1'],
      ['a', ''],
    ] as const) {
      assert.throws(() => nftInstrumentIdText(collection, token), TypeError);
    }
  });

  test('refuses content that is not text', () => {
    for (const bad of [{ name: 42 }, { name: null }, { name: 'x', contentHash: 42 }]) {
      assert.throws(() => renderNftMetadata(bad as unknown as NftContent), {
        name: 'TypeError',
        message: /must be text$/,
      });
    }
  });

  test('reads the display data and renders conforming metadata', () => {
    assert.deepEqual(readNftContent({ ...META, [NFT_META_KEYS.description]: '', other: 'x' }), {
      name: 'Poster 1',
      image: 'https://example.com/1.png',
    });
    const contentHash = `sha256:${'ab'.repeat(32)}`;
    assert.deepEqual(renderNftMetadata({ name: 'Item', contentHash }, { 'example.com/seats': '4' }).values, {
      'cip-133/nft-name': 'Item',
      'cip-133/nft-content-hash': contentHash,
      'example.com/seats': '4',
    });
    assert.throws(() => renderNftMetadata({ image: 'x' }), /nft-name is required/);
    assert.throws(() => renderNftMetadata({ name: 'Item', contentHash: 'sha256:abc' }), /content-hash/);
    assert.throws(() => renderNftMetadata({}, { 'cip-133/other': 'x' }), /cip-133\/other.*nft-name is required/);
    const proto = JSON.parse('{"__proto__":"x"}') as Record<string, string>;
    assert.deepEqual(Object.keys(renderNftMetadata({ name: 'Item' }, proto).values), ['cip-133/nft-name', '__proto__']);
  });

  test('reports the problems that the Daml function nftMetaProblems reports', () => {
    assert.deepEqual(nftMetaProblems({ values: { ...META, [NFT_META_KEYS.description]: '' } }), []);
    assert.deepEqual(
      nftMetaProblems({ values: { [NFT_META_KEYS.name]: '', 'cip-133/nft-color': 'red', 'example.com/k': 'v' } }),
      ['meta: cip-133/nft-name must be non-empty']
    );
    assert.equal(nftMetaProblems({ values: { ...META, [NFT_META_KEYS.contentHash]: 'md5' } }).length, 1);
  });

  test('reads and checks the collection, expiry, royalty and final keys', () => {
    const content = {
      name: 'Item',
      collectionName: 'Posters',
      collectionUri: 'https://example.com/posters.json',
      expiresAt: '2028-02-29T00:00:00Z',
      royaltyBps: '250',
      royaltyRecipient: 'artist::1220ab',
      contentFinal: 'true',
    };
    const { values } = renderNftMetadata(content);
    assert.deepEqual(readNftContent(values), content);
    assert.deepEqual(readNftContent({ ...META, [NFT_META_KEYS.expiresAt]: '' }), {
      ...readNftContent(META),
      expiresAt: '',
    });

    for (const expiresAt of ['2027-02-29T00:00:00Z', '2027-01-31', '2027-01-31T24:00:00Z', '0000-01-01T00:00:00Z']) {
      assert.throws(() => renderNftMetadata({ name: 'Item', expiresAt }), /nft-expires-at must be a UTC time/);
    }
    for (const royaltyBps of ['0', '010', '10001', '-5', '2.5']) {
      assert.throws(() => renderNftMetadata({ ...content, royaltyBps }), /nft-royalty-bps must be a whole number/);
      const read = readNftContent({ ...values, [NFT_META_KEYS.royaltyBps]: royaltyBps });
      assert.equal(read.royaltyBps ?? read.royaltyRecipient, undefined);
    }
    assert.throws(() => renderNftMetadata({ name: 'Item', royaltyBps: '250' }), /must be set together/);
    assert.throws(() => renderNftMetadata({ ...content, royaltyRecipient: 'a@b' }), /must be a party id/);
    assert.deepEqual(readNftContent({ ...META, [NFT_META_KEYS.royaltyBps]: '250' }), readNftContent(META));
    assert.throws(() => renderNftMetadata({ name: 'Item', contentFinal: 'yes' }), /nft-content-final must be true/);
    assert.deepEqual(readNftContent({ ...META, [NFT_META_KEYS.contentFinal]: 'yes' }), readNftContent(META));
  });

  test('reads what an offer says of its item, and refuses those keys on an item', () => {
    const { mode, revocable } = NFT_OFFER_KEYS;
    assert.deepEqual(readNftOfferTerms({ ...META, [mode]: 'soulbound', [revocable]: 'true' }), {
      soulbound: true,
      revocable: true,
    });
    assert.deepEqual(readNftOfferTerms({ [mode]: 'transferable', [revocable]: 'false' }), {
      soulbound: false,
      revocable: false,
    });
    assert.deepEqual(readNftOfferTerms({ ...META, [mode]: 'other', [revocable]: 'yes' }), {});
    assert.deepEqual(nftMetaProblems({ values: { ...META, [mode]: 'soulbound', [revocable]: 'true' } }), [
      `meta: ${mode} describes an offer and is not set on an item`,
      `meta: ${revocable} describes an offer and is not set on an item`,
    ]);
  });

  test('tells a valid item from an expired one and from one whose expiry cannot be read', () => {
    const at = (expiresAt: string, now: string) =>
      nftValidity({ ...META, [NFT_META_KEYS.expiresAt]: expiresAt }, new Date(now)).status;
    assert.equal(nftValidity(META, new Date()).status, 'no-expiry');
    assert.equal(at('2027-01-31T00:00:00Z', '2027-01-30T23:59:59.999Z'), 'valid');
    assert.equal(at('2027-01-31T00:00:00Z', '2027-01-31T00:00:00Z'), 'expired');
    for (const expiresAt of ['', 'never', '2027-01-31']) assert.equal(at(expiresAt, '2020-01-01'), 'unreadable');
    assert.equal(at('2027-01-31T00:00:00Z', 'not a date'), 'unreadable');
  });
});

describe('Nft views', () => {
  test('reads a view, with absent and tagged Optional fields', () => {
    assert.deepEqual(readNftView({ mode: 'NftMode_Soulbound' }), {
      mode: 'NftMode_Soulbound',
      uniqueness: null,
      revocable: null,
      supersedes: null,
    });
    assert.deepEqual(
      readNftView({ mode: 'NftMode_Soulbound', uniqueness: NONE, revocable: some(true), supersedes: some(ITEM) }),
      { mode: 'NftMode_Soulbound', uniqueness: null, revocable: true, supersedes: ITEM }
    );
    for (const bad of [
      null,
      [SOULBOUND],
      { mode: 'NftMode_Other' },
      { mode: 'constructor' },
      { ...SOULBOUND, uniqueness: 'constructor' },
      { ...SOULBOUND, revocable: 'yes' },
      { ...SOULBOUND, supersedes: { admin: REGISTRY } },
    ]) {
      assert.equal(readNftView(bad), undefined);
    }
  });

  test('finds a view by package name or package id', () => {
    assert.deepEqual(nftViewOf(soulbound), SOULBOUND);
    assert.deepEqual(nftViewOf(holding({ [packageIdForm(NFT_INTERFACE_ID)]: SOULBOUND })), SOULBOUND);
    const inherited = Object.create({ [NFT_INTERFACE_ID]: SOULBOUND }) as Record<string, unknown>;
    assert.equal(nftViewOf(holding(inherited)), undefined);
  });

  test('tells an absent view from an unreadable one', () => {
    assert.deepEqual(readNftViewOf({ contractId: '00c' }), { status: 'absent' });
    assert.deepEqual(readNftViewOf(ordinary), { status: 'absent' });
    for (const value of [null, undefined, {}, { mode: 'NftMode_Other' }]) {
      const unreadable = holding({ [NFT_INTERFACE_ID]: value });
      assert.deepEqual(readNftViewOf(unreadable), { status: 'unreadable' });
      assert.deepEqual(readItem(unreadable), { status: 'invalid', problems: ['Nft view: unreadable'] });
      assert.equal(canOfferTransfer(unreadable), false);
    }
  });

  test('accepts two views of the same name only when they decode to equal values', () => {
    const two = (first: unknown, second: unknown) =>
      holding({ [NFT_INTERFACE_ID]: first, [packageIdForm(NFT_INTERFACE_ID, 'e')]: second });
    const equal = two(TRANSFERABLE, { ...TRANSFERABLE, revocable: some(true), supersedes: undefined });
    assert.deepEqual(nftViewOf(equal), TRANSFERABLE);
    assert.equal(canOfferTransfer(equal), true);
    for (const [first, second] of [
      [TRANSFERABLE, SOULBOUND],
      [null, TRANSFERABLE],
      [
        { ...TRANSFERABLE, supersedes: { admin: REGISTRY, id: 'a' } },
        { ...TRANSFERABLE, supersedes: { admin: REGISTRY, id: 'b' } },
      ],
    ]) {
      assert.deepEqual(readNftViewOf(two(first, second)), { status: 'unreadable' });
      assert.equal(canOfferTransfer(two(first, second)), false);
    }
  });

  test('returns a raw view only when exactly one matches', () => {
    const [a, b] = [packageIdForm(NFT_INTERFACE_ID, 'a'), packageIdForm(NFT_INTERFACE_ID, 'b')];
    assert.equal(interfaceViewOf(holding({ [a]: SOULBOUND }), NFT_INTERFACE_ID), SOULBOUND);
    assert.equal(interfaceViewOf(holding({ [a]: SOULBOUND, [b]: SOULBOUND }), NFT_INTERFACE_ID), undefined);
  });
});

describe('items', () => {
  test('describes an item for a wallet', () => {
    assert.deepEqual(itemOf(holding({ [NFT_INTERFACE_ID]: SOULBOUND, [CREDENTIAL_INTERFACE_ID]: CREDENTIAL })), {
      contractId: '00c',
      instrumentId: ITEM,
      owner: ALICE,
      locked: false,
      nft: SOULBOUND,
      content: { name: 'Poster 1', image: 'https://example.com/1.png' },
      idParts: { collectionId: 'posters', tokenId: '1' },
      soulbound: true,
      transferable: false,
      problems: [],
      credential: { ...CREDENTIAL, meta: { values: Object.create(null) as object } },
    });
    assert.deepEqual(readItem(ordinary), { status: 'token' });
    assert.deepEqual(nftContentOf({}), {});
  });

  test('offers no transfer of a soulbound or locked item', () => {
    assert.equal(isSoulbound(soulbound), true);
    assert.equal(canOfferTransfer(soulbound), false);
    assert.equal(canOfferTransfer(transferable), true);
    assert.equal(canOfferTransfer({ ...transferable, locked: true }), false);
    assert.equal(itemOf({ ...transferable, locked: true }).transferable, false);
    assert.equal(canOfferTransfer(ordinary), true);
  });
});

describe('invalid items', () => {
  const problemsOf = (value: NftProfileHolding) => {
    assert.equal(canOfferTransfer(value), false);
    const reading = readItem(value);
    assert.equal(reading.status, 'invalid');
    return (reading as { problems: readonly string[] }).problems;
  };

  test('an item id without an Nft view is not an ordinary token: it may be soulbound', () => {
    assert.deepEqual(problemsOf(holding({})), ['Nft view: missing; the query must ask for it']);
    assert.equal(problemsOf(holding({}, { instrumentId: { admin: REGISTRY, id: 'cip-133/id:nft/x' } })).length, 2);
  });

  test('an Nft view does not make a balance an item', () => {
    const views = { [NFT_INTERFACE_ID]: TRANSFERABLE };
    for (const amount of ['1000.0', '1.5', '0.1', '10', '-1', '']) {
      assert.deepEqual(problemsOf(holding(views, { amount })), ['amount: must be 1.0']);
    }
    for (const amount of ['1', '1.0', '1.0000000000'])
      assert.equal(itemOf(holding(views, { amount })).transferable, true);
    assert.deepEqual(problemsOf(holding(views, { owner: null })), ['account.owner: must be set']);
    assert.match(
      problemsOf(holding(views, { instrumentId: { admin: REGISTRY, id: 'USD' } }))[0] ?? '',
      /^instrumentId\.id: must have the form/
    );
  });

  test('reports what the registry wrote against the profile, and still shows the item', () => {
    const item = itemOf(holding({ [NFT_INTERFACE_ID]: { ...TRANSFERABLE, supersedes: ITEM } }, { meta: {} }));
    assert.deepEqual(item.problems, [
      'meta: cip-133/nft-name is required',
      'supersedes: an item cannot supersede itself',
    ]);
    assert.equal(item.transferable, true);
  });
});

describe('Credential views', () => {
  test('reads a credential and its claims', () => {
    const credential = readCredentialView({ ...CREDENTIAL, validFrom: some('2026-01-01T00:00:00Z'), validUntil: NONE });
    assert.ok(credential);
    assert.equal(credential.validFrom, '2026-01-01T00:00:00Z');
    assert.equal(credential.validUntil, null);
    assert.equal(credentialClaim(credential, 'example.com/class', ID), 'A');
    assert.equal(credentialClaim(credential, 'example.com/class'), undefined);
    const claim = { subject: ID, property: 'example.com/class', value: 'B' };
    const conflicting = { claims: [...credential.claims, claim] };
    assert.equal(credentialClaim(conflicting, 'example.com/class', ID), undefined);
    assert.equal(holderCanRevokeCredential(credential), false);
    assert.equal(holderCanRevokeCredential({ holder: ALICE, revokableBy: [[ALICE]] }), true);
    for (const bad of [
      { claims: [{ property: 'p' }] },
      { validFrom: 'yesterday' },
      { validUntil: '2026-02-30T00:00:00Z' },
      { revokableBy: [[1]] },
      { holder: '' },
      { meta: { values: { k: 1 } } },
    ]) {
      assert.equal(readCredentialView({ ...CREDENTIAL, ...bad }), undefined);
    }
  });

  test('returns a credential only when it fits the holding and its issuer signed', () => {
    const withCredential = (change: object, signatories?: string[]) =>
      holding({ [CREDENTIAL_INTERFACE_ID]: { ...CREDENTIAL, ...change } }, signatories && { signatories });
    assert.equal(holdingCredentialOf(withCredential({}))?.issuer, REGISTRY);
    assert.equal(holdingCredentialOf(withCredential({ admin: OTHER })), undefined);
    assert.equal(holdingCredentialOf(withCredential({ holder: OTHER })), undefined);
    assert.equal(holdingCredentialOf(withCredential({ issuer: ISSUER })), undefined);
    assert.equal(holdingCredentialOf(withCredential({ issuer: ISSUER }, [REGISTRY])), undefined);
    assert.equal(holdingCredentialOf(withCredential({ issuer: ISSUER }, [REGISTRY, ISSUER]))?.issuer, ISSUER);
    // The unchecked view is still available.
    assert.equal(credentialViewOf(withCredential({ issuer: ISSUER }))?.issuer, ISSUER);
  });
});
