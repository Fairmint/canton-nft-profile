// SPDX-License-Identifier: Apache-2.0

/**
 * The full life of an ordinary NFT, a festival ticket, with Digital Asset's wallet SDK as each holder's wallet:
 *
 * 1. The registry offers the ticket to holder A with its collection, expiry and royalty details, and A accepts.
 * 2. The registry changes the ticket's content and marks it final. Its instrument id stays the same, and the ledger
 *    refuses another change.
 * 3. A cannot transfer half of it. A transfers all of it to holder B, who accepts.
 * 4. A verifier with no stake in the ticket checks it with `Nft_PublicFetch`.
 * 5. B burns the ticket. Nobody holds it afterwards.
 *
 * And of a soulbound item, an attendance badge: A accepts it, and neither the registry nor the ledger lets A transfer
 * it.
 *
 * And of three revocable vouchers: A allocates them together to a settlement without a deadline, the registry revokes
 * two of them one by one, and closes the allocation with both records. A's third voucher is free again. This needs
 * `NftProfileReference-v01` 0.2.1.
 *
 * The registry's own steps go through `LedgerClient`, pinned to the packages the participant runs for these parties.
 * The holders' steps go through the wallet SDK alone, so their participants pick the packages, as they would for any
 * wallet. What they create must be of the registry's package. The run throws when a step does not behave as described,
 * and returns the update id of every step.
 */

import {
  NFT_ID_NAMESPACE,
  NFT_NAME_KEY,
  PREAPPROVAL_CONTEXT_KEY,
  PROFILE_NAMESPACE,
  REFERENCE_PACKAGE_NAME,
  SOULBOUND_TRANSFER_REFUSAL,
  isReferenceTemplate,
  templateRef,
  type NftAllocation,
  type NftMode,
  type NftRules,
  type ReferenceTemplate,
} from '../../../src/daml.ts';
import {
  LedgerClient,
  createdEvents,
  eventually,
  type AuthProvider,
  type CreatedEvent,
  type PackageReference,
  type Transaction,
} from '../../../src/evidence/ledger-client.ts';
import { packageIdOf, packageIds, pinProblems, resolvePackages } from '../../../src/evidence/packages.ts';
import { REVIEWER_PACK_FORMAT, evidenceRequirements, type EvidenceParties } from '../../../src/evidence/runner.ts';
import { verifyReviewerPack } from '../../../src/evidence/verify.ts';
import { BURN_ACCOUNT, DaWalletSdkHolder, WALLET, describeError, type PrefetchedFactory } from './holder.ts';

export const LIFE_FORMAT = 'canton-nft-profile/nft-life/v1';
export const LIFE_COLLECTIONS = {
  ticket: 'harbor-lights-2027',
  badge: 'harbor-lights-badges',
  voucher: 'harbor-lights-vouchers',
} as const;

/** The first version that closes an allocation of which several items were revoked. */
export const LIFE_REFERENCE_MIN_VERSION = '0.2.1';
const DAY_MS = 86_400_000;
const VISIBILITY_MS = 60_000;
/** The field the ledger names when it refuses a part of an item. */
const PART_REFUSAL = 'transfer.amount';
/** What it says when it refuses a change of final content. */
const FINAL_REFUSAL = "the item's content is final";

export interface LifeOptions {
  /** The registry's participant. */
  ledgerApiUrl: string;
  /** Credentials for the registry, its operator and the verifier. */
  auth: AuthProvider;
  parties: EvidenceParties & { verifier: string };
  /** The wallets of `parties.holderA` and `parties.holderB`. */
  walletA: DaWalletSdkHolder;
  walletB: DaWalletSdkHolder;
  /** The packages and the synchronizer a plan reported. The run refuses any other, before its first write. */
  packages?: readonly PackageReference[];
  synchronizerId?: string;
  log?: (line: string) => void;
}

export interface LifeStep {
  name: string;
  description: string;
  /** Who acted: the registry through its own ledger access, or a holder through the wallet SDK. */
  by: 'registry' | 'holder A' | 'holder B' | 'verifier';
  /** Absent when the step was refused. */
  updateId?: string;
  refused?: string;
}

export interface LifeReport {
  format: typeof LIFE_FORMAT;
  generatedAt: string;
  wallet: typeof WALLET;
  /** The packages the registry's submissions were pinned to. */
  packages: PackageReference[];
  synchronizerId: string;
  parties: LifeOptions['parties'];
  ticket: { instrumentId: string; mintedMeta: Record<string, string>; updatedMeta: Record<string, string> };
  badge: { instrumentId: string; meta: Record<string, string> };
  steps: LifeStep[];
}

class LifeError extends Error {
  override name = 'LifeError';
}

function required<T>(value: T | undefined, what: string): T {
  if (value === undefined) throw new LifeError(`${what}: not found`);
  return value;
}

const account = (owner: string) => ({ owner, provider: null, id: '' });

function image(title: string, color: string): string {
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 200"><rect width="320" height="200" rx="16" fill="${color}"/>` +
    `<text x="160" y="108" fill="#fff" font-family="sans-serif" font-size="24" text-anchor="middle">${title}</text></svg>`;
  return `data:image/svg+xml;base64,${btoa(svg)}`;
}

/** The ticket's content. The gate is what the registry changes later. */
function ticketMeta(gate: string, color: string, royaltyRecipient: string): Record<string, string> {
  return {
    [NFT_NAME_KEY]: 'Harbor Lights 2027: day pass',
    [`${PROFILE_NAMESPACE}nft-description`]: `Admits one person on 12 June 2027. Enter at the ${gate} gate.`,
    [`${PROFILE_NAMESPACE}nft-image`]: image(`Day pass: ${gate} gate`, color),
    [`${PROFILE_NAMESPACE}nft-collection-name`]: 'Harbor Lights 2027',
    [`${PROFILE_NAMESPACE}nft-collection-uri`]: 'https://example.com/harbor-lights-2027/collection.json',
    [`${PROFILE_NAMESPACE}nft-expires-at`]: '2027-06-13T04:00:00Z',
    [`${PROFILE_NAMESPACE}nft-royalty-bps`]: '500',
    [`${PROFILE_NAMESPACE}nft-royalty-recipient`]: royaltyRecipient,
  };
}

/** The same context without the receiver's pre-approval, so that the transfer waits for B to accept it. */
function withoutPreapproval(factory: PrefetchedFactory): PrefetchedFactory {
  const { choiceContextData, disclosedContracts } = factory.choiceContext;
  const { [PREAPPROVAL_CONTEXT_KEY]: preapproval, ...values } = choiceContextData.values;
  if (preapproval === undefined) return factory;
  const { value } = preapproval as { value: string };
  return {
    ...factory,
    choiceContext: {
      choiceContextData: { ...choiceContextData, values },
      disclosedContracts: disclosedContracts.filter(({ contractId }) => contractId !== value),
    },
  };
}

export async function runNftLife(options: LifeOptions): Promise<LifeReport> {
  const { parties, walletA, walletB } = options;
  const { admin, operator, holderA, holderB, verifier } = parties;
  const log = options.log ?? (() => {});
  if (walletA.party !== holderA || walletB.party !== holderB) throw new LifeError('a wallet holds another party');
  // Otherwise the report would claim that a party with no stake in the ticket verified it.
  if ([admin, operator, holderA, holderB].includes(verifier)) throw new LifeError('the verifier has another role');

  const steps: LifeStep[] = [];
  const record = (step: LifeStep) => {
    steps.push(step);
    log(`${step.name} (${step.by}): ${step.updateId ?? `refused: ${step.refused?.slice(0, 200)}`}`);
  };
  const registryStep = (name: string, description: string, { updateId }: { updateId: string }) =>
    record({ name, description, by: 'registry', updateId });

  // The registry's rules, which accept burns, with both collections declared.
  const connection = { url: options.ledgerApiUrl, auth: options.auth };
  const reader = new LedgerClient(connection);
  const existing = (await reader.activeContracts(admin, { template: templateRef('NftRules') })).filter(({ event }) => {
    const { operators } = event.createArgument as { operators: string[] };
    return operators.length === 1 && operators[0] === operator;
  });
  if (existing.length > 1) throw new LifeError(`${existing.length} rules of this registry and operator`);
  const rulesOn = existing[0]?.synchronizerId;
  if (options.synchronizerId !== undefined && rulesOn !== undefined && rulesOn !== options.synchronizerId) {
    throw new LifeError(`the rules are on synchronizer ${rulesOn}, not ${options.synchronizerId}`);
  }
  // One version for everybody, new enough for every step, before the first write.
  const requirements = evidenceRequirements(parties).map((requirement) =>
    requirement.packageName === REFERENCE_PACKAGE_NAME
      ? { ...requirement, minVersion: LIFE_REFERENCE_MIN_VERSION }
      : requirement
  );
  const { references: packages, synchronizerId } = await resolvePackages(
    reader,
    admin,
    requirements,
    options.synchronizerId ?? rulesOn
  );
  const pins = options.packages === undefined ? [] : pinProblems(packages, options.packages);
  if (pins.length > 0) throw new LifeError(pins.join('; '));
  const withVerifier = await resolvePackages(
    reader,
    admin,
    requirements.map((requirement) => ({ ...requirement, parties: [...requirement.parties, verifier] })),
    synchronizerId
  );
  if (packageIds(withVerifier.references).join() !== packageIds(packages).join()) {
    throw new LifeError("the verifier's participant runs other package versions than the holders'");
  }
  const ledger = new LedgerClient({
    ...connection,
    packageIdSelectionPreference: packageIds(packages),
    synchronizerId,
  });
  const exercise = (
    actAs: string[],
    template: ReferenceTemplate,
    contractId: string,
    choice: string,
    choiceArgument: unknown
  ) =>
    ledger.submit({
      actAs,
      commands: [{ ExerciseCommand: { templateId: templateRef(template), contractId, choice, choiceArgument } }],
    });
  /** The holders' participants pick their own packages and synchronizer, so what they create is checked against ours. */
  const asPlanned = <T extends { event: CreatedEvent; synchronizerId: string }>(contract: T): T => {
    const { event } = contract;
    if (packageIdOf(event.templateId) !== packages[0]?.packageId || contract.synchronizerId !== synchronizerId) {
      throw new LifeError(`${event.templateId} on ${contract.synchronizerId}: a holder's step used another package`);
    }
    return contract;
  };
  const createdOf = (transaction: Transaction, template: ReferenceTemplate) =>
    required(
      createdEvents(transaction).find((event) => isReferenceTemplate(event, template)),
      `${template} created by ${transaction.updateId}`
    );

  // Checked before the first write, so that a conflict changes nothing.
  const isDeclared = (from: CreatedEvent | undefined, collectionId: string): boolean => {
    const collections = new Map((from?.createArgument as NftRules | undefined)?.collections);
    if (!collections.has(collectionId)) return false;
    const uniqueness = collections.get(collectionId);
    if (uniqueness !== 'NftUniqueness_Policy') {
      throw new LifeError(`${collectionId} is declared with uniqueness ${String(uniqueness)}`);
    }
    return true;
  };
  for (const collectionId of Object.values(LIFE_COLLECTIONS)) isDeclared(existing[0]?.event, collectionId);

  let rules: CreatedEvent;
  if (existing[0] === undefined) {
    const createArguments = { admin, operators: [operator], burnsAccepted: true, collections: [] };
    const created = await ledger.submit({
      actAs: [admin, operator],
      commands: [{ CreateCommand: { templateId: templateRef('NftRules'), createArguments } }],
    });
    rules = createdOf(created, 'NftRules');
    registryStep('create-rules', 'The registry and its operator create the rules.', created);
  } else {
    rules = existing[0].event;
    if (!(rules.createArgument as { burnsAccepted: boolean }).burnsAccepted) {
      const updated = await exercise([admin, operator], 'NftRules', rules.contractId, 'NftRules_UpdateSettings', {
        newOperators: [operator],
        newBurnsAccepted: true,
      });
      rules = createdOf(updated, 'NftRules');
      registryStep('accept-burns', 'The registry and its operator let holders burn their items.', updated);
    }
  }
  for (const collectionId of Object.values(LIFE_COLLECTIONS)) {
    if (isDeclared(rules, collectionId)) continue;
    const transaction = await exercise([admin], 'NftRules', rules.contractId, 'NftRules_DeclareCollection', {
      collectionId,
      uniqueness: 'NftUniqueness_Policy',
    });
    rules = createdOf(transaction, 'NftRules');
    registryStep(`declare-collection:${collectionId}`, `The registry declares ${collectionId}.`, transaction);
  }

  const issue = async (
    label: string,
    collection: keyof typeof LIFE_COLLECTIONS,
    mode: NftMode,
    meta: Record<string, string>,
    revocable: true | null = null
  ) => {
    const instrumentId = `${NFT_ID_NAMESPACE}${LIFE_COLLECTIONS[collection]}/${crypto.randomUUID()}`;
    const now = Date.now();
    const offered = await exercise([admin], 'NftRules', rules.contractId, 'NftRules_OfferMint', {
      receiver: account(holderA),
      item: {
        instrumentId: { admin, id: instrumentId },
        meta: { values: meta },
        nft: { mode, uniqueness: 'NftUniqueness_Policy', revocable, supersedes: null },
      },
      collectionCid: null,
      requestedAt: new Date(now - 60_000).toISOString(),
      executeBefore: new Date(now + DAY_MS).toISOString(),
      reason: '',
      preapprovalCid: null,
    });
    registryStep(`offer:${label}`, `The registry offers the ${label} to holder A.`, offered);
    const accepted = await acceptAs(walletA, instrumentId);
    record({ name: `accept:${label}`, description: `Holder A accepts the ${label}.`, by: 'holder A', ...accepted });
    return instrumentId;
  };
  const acceptAs = async (wallet: DaWalletSdkHolder, instrumentId: string) => {
    const pending = await eventually(
      async () => required((await wallet.pendingOf(instrumentId))[0], `the offer of ${instrumentId}`),
      VISIBILITY_MS
    );
    const { updateId } = await eventually(() => wallet.accept(pending.contractId), VISIBILITY_MS);
    return { updateId };
  };
  /** The item as its holder's wallet shows it, once the wallet does. */
  const heldBy = (wallet: DaWalletSdkHolder, instrumentId: string, not?: string) =>
    eventually(
      async () =>
        required(
          (await wallet.holdingsOf(instrumentId)).find(({ contractId }) => contractId !== not),
          `${instrumentId} in the holder's wallet`
        ),
      VISIBILITY_MS
    );
  /** The error a step fails with. It must contain `expected`, or the step was refused for another reason. */
  const refusal = async (action: () => Promise<unknown>, expected: string): Promise<string> => {
    let error: string;
    try {
      await action();
    } catch (reason) {
      error = describeError(reason);
      if (!error.includes(expected)) throw new LifeError(`refused for another reason: ${error}`);
      return error.slice(0, 2_000);
    }
    throw new LifeError(`expected a refusal that mentions "${expected}"`);
  };

  // 1. The ticket is issued.
  const ticketId = await issue('ticket', 'ticket', 'NftMode_Transferable', ticketMeta('north', '#1d4ed8', admin));
  const minted = await heldBy(walletA, ticketId);
  // The holder may be on another participant, which can be ahead of the registry's.
  const seenByRegistry = (contractId: string) =>
    eventually(async () => {
      const holdings = await reader.activeContracts(admin, { template: templateRef('NftHolding') });
      return required(
        holdings.find(({ event }) => event.contractId === contractId),
        "the item on the registry's participant"
      );
    }, VISIBILITY_MS).then(asPlanned);
  await seenByRegistry(minted.contractId);

  // 2. Its content changes once more, and its id does not.
  const newMeta = { ...ticketMeta('east', '#7c3aed', admin), [`${PROFILE_NAMESPACE}nft-content-final`]: 'true' };
  const changed = await exercise([admin], 'NftHolding', minted.contractId, 'NftHolding_UpdateContent', {
    rulesCid: rules.contractId,
    newMeta: { values: newMeta },
    reason: 'The entrance moved to the east gate',
  });
  registryStep(
    'update-content:ticket',
    "The registry changes the ticket's gate and marks the content final. Its id stays the same.",
    changed
  );
  const updated = await heldBy(walletA, ticketId, minted.contractId);
  for (const [key, value] of Object.entries(newMeta)) {
    if (updated.meta[key] !== value) throw new LifeError(`the wallet does not show the new ${key}`);
  }
  const final = await refusal(
    () =>
      exercise([admin], 'NftHolding', updated.contractId, 'NftHolding_UpdateContent', {
        rulesCid: rules.contractId,
        newMeta: { values: ticketMeta('south', '#b91c1c', admin) },
        reason: 'Another change',
      }),
    FINAL_REFUSAL
  );
  record({
    name: 'update-final:ticket',
    description: 'The registry tries to change the final content. The ledger refuses.',
    by: 'registry',
    refused: final,
  });

  // 3. It moves as a whole only. The context the registry gave for the whole ticket goes past the registry's own check.
  const wholeContext = withoutPreapproval(
    DaWalletSdkHolder.prefetchedOf(
      await eventually(() => walletA.prepareTransferDirect(ticketId, holderB), VISIBILITY_MS)
    )
  );
  const whole = await walletA.prepareTransferDirect(ticketId, holderB, wholeContext);
  const half = await refusal(
    async () => walletA.submit(await walletA.prepareTransferDirect(ticketId, holderB, wholeContext, '0.5')),
    PART_REFUSAL
  );
  record({
    name: 'transfer-half:ticket',
    description: 'Holder A tries to transfer half of the ticket. The ledger refuses.',
    by: 'holder A',
    refused: half,
  });
  const sent = await walletA.submit(whole);
  record({
    name: 'transfer:ticket',
    description: 'Holder A transfers the ticket to holder B.',
    by: 'holder A',
    updateId: sent.updateId,
  });
  const received = await acceptAs(walletB, ticketId);
  record({ name: 'accept-transfer:ticket', description: 'Holder B accepts it.', by: 'holder B', ...received });
  const heldByB = await heldBy(walletB, ticketId);

  // The badge does not move at all.
  const badgeMeta = {
    [NFT_NAME_KEY]: 'Harbor Lights 2027: volunteer',
    [`${PROFILE_NAMESPACE}nft-image`]: image('Volunteer', '#0f766e'),
    [`${PROFILE_NAMESPACE}nft-collection-name`]: 'Harbor Lights 2027 badges',
  };
  const badgeId = await issue('badge', 'badge', 'NftMode_Soulbound', badgeMeta);
  const badge = await heldBy(walletA, badgeId);
  await seenByRegistry(badge.contractId);
  const byRegistry = await eventually(
    () => refusal(() => walletA.prepareTransferDirect(badgeId, holderB), SOULBOUND_TRANSFER_REFUSAL),
    VISIBILITY_MS
  );
  record({
    name: 'transfer-badge:registry',
    description: 'Holder A tries to transfer the soulbound badge. The registry refuses.',
    by: 'holder A',
    refused: byRegistry,
  });
  const byLedger = await refusal(
    async () => walletA.submit(await walletA.prepareTransferDirect(badgeId, holderB, wholeContext)),
    SOULBOUND_TRANSFER_REFUSAL
  );
  record({
    name: 'transfer-badge:ledger',
    description: "Holder A goes past the registry's check. The ledger refuses.",
    by: 'holder A',
    refused: byLedger,
  });
  if ((await heldBy(walletA, badgeId)).contractId !== badge.contractId) throw new LifeError('the badge changed');

  // 4. A party with no stake in the ticket verifies it.
  const ticket = await seenByRegistry(heldByB.contractId);
  const verification = await verifyReviewerPack(
    {
      format: REVIEWER_PACK_FORMAT,
      admin,
      requiredSignatories: [operator],
      items: [
        {
          label: 'transferable',
          mode: 'NftMode_Transferable',
          instrumentId: { admin, id: ticketId },
          owner: holderB,
          signatories: ticket.event.signatories ?? [],
          contractId: ticket.event.contractId,
          templateId: ticket.event.templateId,
          synchronizerId: ticket.synchronizerId,
          createdEventBlob: ticket.event.createdEventBlob ?? '',
          updateId: received.updateId,
        },
      ],
    },
    {
      ledgerApiUrl: options.ledgerApiUrl,
      auth: options.auth,
      verifier,
      // The verifier may pick a newer version than the one this run created the ticket with.
      acceptedPackageIds: packages.slice(0, 1).map(({ packageId }) => packageId),
    }
  );
  const verified = verification.items[0];
  if (!verification.passed || verified?.updateId === undefined) {
    throw new LifeError(`the verifier did not pass the ticket: ${JSON.stringify(verification)}`);
  }
  record({
    name: 'verify:ticket',
    description: 'A party with no stake in the ticket verifies it with Nft_PublicFetch.',
    by: 'verifier',
    updateId: verified.updateId,
  });

  // 5. The ticket is used up.
  const burned = await walletB.submit(
    await eventually(() => walletB.prepareTransferDirect(ticketId, BURN_ACCOUNT), VISIBILITY_MS)
  );
  record({
    name: 'burn:ticket',
    description: 'Holder B burns the ticket.',
    by: 'holder B',
    updateId: burned.updateId,
  });
  await eventually(async () => {
    const left = (await reader.activeContracts(admin, { template: templateRef('NftHolding') })).filter(
      ({ event }) =>
        (event.createArgument as { holding: { instrumentId: { id: string } } }).holding.instrumentId.id === ticketId
    );
    if (left.length > 0) throw new LifeError('somebody still holds the burned ticket');
  }, VISIBILITY_MS);

  // Three revocable vouchers wait in one allocation without a deadline. Two are revoked alone, so it cannot end by itself.
  const voucherIds: string[] = [];
  for (const number of [1, 2, 3]) {
    const meta = {
      [NFT_NAME_KEY]: `Harbor Lights 2027: meal voucher ${number}`,
      [`${PROFILE_NAMESPACE}nft-image`]: image(`Meal voucher ${number}`, '#b45309'),
      [`${PROFILE_NAMESPACE}nft-collection-name`]: 'Harbor Lights 2027 vouchers',
    };
    voucherIds.push(await issue(`voucher-${number}`, 'voucher', 'NftMode_Transferable', meta, true));
  }
  const inputs: string[] = [];
  for (const id of voucherIds) inputs.push((await heldBy(walletA, id)).contractId);
  const settlementId = `harbor-lights-vouchers/${crypto.randomUUID()}`;
  const allocated = await eventually(
    async () => walletA.submit(await walletA.prepareAllocation(voucherIds, inputs, holderB, operator, settlementId)),
    VISIBILITY_MS
  );
  record({
    name: 'allocate:vouchers',
    description: 'Holder A allocates three revocable vouchers to one settlement, which has no deadline.',
    by: 'holder A',
    updateId: allocated.updateId,
  });
  const allocationOf = async () =>
    (await reader.activeContracts(admin, { template: templateRef('NftAllocation') })).find(
      ({ event }) => (event.createArgument as { settlement: { id: string } }).settlement.id === settlementId
    );
  const { event: allocation } = await eventually(
    async () => required(await allocationOf(), 'the allocation'),
    VISIBILITY_MS
  ).then(asPlanned);
  const { lockedHolding, furtherItems } = allocation.createArgument as NftAllocation;
  const locked = [
    required(lockedHolding ?? undefined, 'the first voucher'),
    ...(furtherItems ?? []).map((item) => item.lockedHolding),
  ];
  if (locked.length !== voucherIds.length) throw new LifeError(`the allocation holds ${locked.length} vouchers`);
  const records: string[] = [];
  for (const [index, holdingCid] of locked.slice(0, 2).entries()) {
    const revoked = await exercise([admin], 'NftHolding', holdingCid, 'NftHolding_Revoke', {
      rulesCid: rules.contractId,
      reason: 'The caterer withdrew',
      pending: null,
    });
    records.push(createdOf(revoked, 'NftRevokedLock').contractId);
    registryStep(`revoke:voucher-${index + 1}`, `The registry revokes voucher ${index + 1} alone.`, revoked);
  }
  const closed = await exercise([admin], 'NftRevokedLock', records[0] as string, 'NftRevokedLock_Close', {
    rulesCid: rules.contractId,
    pending: { tag: 'NftPending_Allocation', value: allocation.contractId },
    furtherRecords: records.slice(1),
  });
  registryStep(
    'close:vouchers',
    'The registry closes the allocation with the records of both revoked vouchers. The third voucher is free again.',
    closed
  );
  await heldBy(walletA, voucherIds[2] as string, inputs[2]);
  if ((await allocationOf()) !== undefined) throw new LifeError('the allocation is still open');
  const left = await reader.activeContracts(admin, { template: templateRef('NftRevokedLock') });
  if (left.some(({ event }) => records.includes(event.contractId))) throw new LifeError('a record is left');
  for (const id of voucherIds.slice(0, 2)) {
    if ((await walletA.holdingsOf(id, true)).length > 0) throw new LifeError('holder A still has a revoked voucher');
  }

  return {
    format: LIFE_FORMAT,
    generatedAt: new Date().toISOString(),
    wallet: WALLET,
    packages,
    synchronizerId,
    parties,
    ticket: { instrumentId: ticketId, mintedMeta: minted.meta, updatedMeta: updated.meta },
    badge: { instrumentId: badgeId, meta: badge.meta },
    steps,
  };
}
