// SPDX-License-Identifier: Apache-2.0

// Synthetic fixtures: placeholder parties and contract ids, no ledger data.

import {
  NFT_ID_NAMESPACE,
  NFT_NAME_KEY,
  REFERENCE_PACKAGE_NAME,
  type Account,
  type NftHolding,
  type NftPreapproval,
  type NftRules,
  type NftTransferInstruction,
  type NftView,
  type ReferenceTemplate,
} from '../src/daml.ts';
import type { ActiveContract, LedgerReader } from '../src/ledger.ts';

export const ADMIN = 'registry-admin::fixture';
export const OPERATOR = 'registry-operator::fixture';
export const OTHER_ADMIN = 'other-registry::fixture';
export const ALICE = 'alice::fixture';
export const BOB = 'bob::fixture';

export const PACKAGE_ID = 'f'.repeat(64);

export function basic(owner: string): Account {
  return { owner, provider: null, id: '' };
}

export const MINT_ACCOUNT: Account = { owner: null, provider: null, id: 'cip-112/mint' };
export const BURN_ACCOUNT: Account = { owner: null, provider: null, id: 'cip-112/burn' };

export const TRANSFERABLE: NftView = {
  mode: 'NftMode_Transferable',
  uniqueness: 'NftUniqueness_Enforced',
  revocable: null,
  supersedes: null,
};

export const SOULBOUND: NftView = {
  mode: 'NftMode_Soulbound',
  uniqueness: 'NftUniqueness_Policy',
  revocable: true,
  supersedes: null,
};

export function instrumentIdText(collectionId: string, tokenId: string): string {
  return `${NFT_ID_NAMESPACE}${collectionId}/${tokenId}`;
}

export function contract<T>(entity: ReferenceTemplate, contractId: string, payload: T): ActiveContract<T> {
  return {
    contractId,
    templateId: `${PACKAGE_ID}:Nft.Profile.Reference:${entity}`,
    packageName: REFERENCE_PACKAGE_NAME,
    payload,
    createdEventBlob: `blob-of-${contractId}`,
    synchronizerId: 'global-domain::fixture',
    createdAt: '2026-11-01T00:00:00Z',
  };
}

export function rules(contractId: string, operators: string[] = [OPERATOR], admin = ADMIN): ActiveContract<NftRules> {
  return contract('NftRules', contractId, { admin, operators, burnsAccepted: true, collections: [] });
}

export function holding(
  contractId: string,
  owner: string,
  collectionId: string,
  tokenId: string,
  nft: NftView,
  options: { admin?: string; operators?: string[]; locked?: boolean; name?: string } = {}
): ActiveContract<NftHolding> {
  const admin = options.admin ?? ADMIN;
  return contract('NftHolding', contractId, {
    admin,
    operators: options.operators ?? [OPERATOR],
    holding: {
      account: basic(owner),
      instrumentId: { admin, id: instrumentIdText(collectionId, tokenId) },
      amount: '1.0000000000',
      lock:
        options.locked === true
          ? { holders: [admin], expiresAt: null, expiresAfter: null, context: 'transfer offer' }
          : null,
      meta: { values: options.name === undefined ? {} : { [NFT_NAME_KEY]: options.name } },
    },
    nft,
  });
}

export function mintOffer(
  contractId: string,
  receiver: string,
  collectionId: string,
  tokenId: string,
  nft: NftView,
  operators: string[] = [OPERATOR]
): ActiveContract<NftTransferInstruction> {
  const instrumentId = { admin: ADMIN, id: instrumentIdText(collectionId, tokenId) };
  return contract('NftTransferInstruction', contractId, {
    admin: ADMIN,
    operators,
    transfer: transferOf(MINT_ACCOUNT, basic(receiver), instrumentId.id, []),
    mintItem: { instrumentId, meta: { values: { [NFT_NAME_KEY]: `Offered ${tokenId}` } }, nft },
  });
}

export function pendingTransfer(
  contractId: string,
  sender: string,
  receiver: string,
  instrumentId: string,
  lockedHoldingCid: string
): ActiveContract<NftTransferInstruction> {
  return contract('NftTransferInstruction', contractId, {
    admin: ADMIN,
    operators: [OPERATOR],
    transfer: transferOf(basic(sender), basic(receiver), instrumentId, [lockedHoldingCid]),
    mintItem: null,
  });
}

/** A pre-approval of transfers with no other limit, except those given. */
export function preapproval(
  contractId: string,
  owner: string,
  limits: Partial<NftPreapproval> = {}
): ActiveContract<NftPreapproval> {
  return contract('NftPreapproval', contractId, {
    admin: ADMIN,
    account: basic(owner),
    operators: null,
    collectionIds: null,
    coversTransfers: true,
    expiresAt: null,
    ...limits,
  });
}

function transferOf(sender: Account, receiver: Account, instrumentId: string, inputs: string[]) {
  return {
    sender,
    receiver,
    amount: '1.0000000000',
    instrumentId: { admin: ADMIN, id: instrumentId },
    requestedAt: '2026-11-01T00:00:00Z',
    executeBefore: '2026-11-02T00:00:00Z',
    inputHoldingCids: inputs,
    meta: { values: {} },
  };
}

/** A ledger that holds the given contracts and records what was asked of it. */
export class FakeLedger implements LedgerReader {
  readonly contracts: ActiveContract[];
  readonly queries: string[] = [];

  constructor(contracts: ActiveContract[]) {
    this.contracts = contracts;
  }

  async activeContracts(templateRef: string): Promise<ActiveContract[]> {
    this.queries.push(templateRef);
    const entity = templateRef.split(':').pop();
    return this.contracts.filter((c) => c.templateId.endsWith(`:${entity}`));
  }

  async contract(contractId: string): Promise<ActiveContract | undefined> {
    this.queries.push(contractId);
    return this.contracts.find((c) => c.contractId === contractId);
  }
}
