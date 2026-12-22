// SPDX-License-Identifier: Apache-2.0

/** From a created event of the Ledger JSON API v2 to a holding that the readers of `wallet.ts` take. */
import { HOLDING_INTERFACE_ID, qualifiedName } from './interfaces.ts';
import type { InstrumentId } from './types.ts';
import { isRecord, nonEmptyString, optionalPayload, readInstrumentId, readMetadata, readTimestamp } from './views.ts';
import { readViewsOf, type NftProfileHolding } from './wallet.ts';

/** A token-standard holding whose registry signed it. */
export interface LedgerHolding extends NftProfileHolding {
  /** The account's provider (custodian), if it has one. */
  readonly provider: string | null;
  /** The account's `id`, `''` for an owner's default account. A transfer names its sender with all three. */
  readonly accountId: string;
  readonly templateId: string;
  readonly meta: Readonly<Record<string, string>>;
  readonly signatories: readonly string[];
  readonly interfaceViews: Readonly<Record<string, unknown>>;
}

/**
 * What reading a created event gives:
 *
 * - `none`: the event has no `Holding` view, so it is another kind of contract or the query did not ask for the view.
 * - `unreadable`: the event is malformed, or the ledger could not compute its `Holding` view. Anyone can create a
 *   contract like that. Log it, and do not alarm the user.
 * - `unsigned`: the registry that the holding names did not sign it. Anyone can create such a contract. Do not show it.
 * - `holding`: a holding signed by its registry.
 */
export type HoldingReading =
  | { readonly status: 'none' }
  | { readonly status: 'unreadable' }
  | { readonly status: 'unsigned' }
  | { readonly status: 'holding'; readonly holding: LedgerHolding };

export interface ReadHoldingOptions {
  /**
   * The current time, less a margin for a clock that is ahead of the ledger's. With it, a lock that has expired no
   * longer counts as a lock: at its `expiresAt`, or `expiresAfter` from the creation of the holding, whichever is
   * earlier. Without it, every lock counts.
   */
  readonly now?: Date | undefined;
}

/** When a lock ends: at a time, a while after the creation of the holding, or, with neither, only by a choice. */
interface Lock {
  expiresAt: string | null;
  expiresAfterMs: number | null;
}

interface HoldingView {
  owner: string | null;
  provider: string | null;
  accountId: string;
  instrumentId: InstrumentId;
  amount: string;
  lock: Lock | null;
  meta: Record<string, string>;
}

/** An optional party: null for None, undefined when it does not read. */
function readOptionalParty(value: unknown): string | null | undefined {
  const payload = optionalPayload(value);
  return payload === null ? null : nonEmptyString(payload);
}

/** A `RelTime`, `{ microseconds }`, in milliseconds, rounded up. */
function readRelTimeMs(value: unknown): number | undefined {
  const microseconds = isRecord(value) ? value['microseconds'] : undefined;
  if (typeof microseconds === 'string' ? !/^-?\d+$/.test(microseconds) : !Number.isInteger(microseconds))
    return undefined;
  return Math.ceil(Number(microseconds) / 1000);
}

/** An optional lock: null for None, undefined when it does not read. */
function readLock(value: unknown): Lock | null | undefined {
  const lock = optionalPayload(value);
  if (lock === null) return null;
  if (!isRecord(lock)) return undefined;
  const rawExpiresAt = optionalPayload(lock['expiresAt']);
  const expiresAt = rawExpiresAt === null ? null : readTimestamp(rawExpiresAt);
  const rawExpiresAfter = optionalPayload(lock['expiresAfter']);
  const expiresAfterMs = rawExpiresAfter === null ? null : readRelTimeMs(rawExpiresAfter);
  return expiresAt === undefined || expiresAfterMs === undefined ? undefined : { expiresAt, expiresAfterMs };
}

/** A timestamp in milliseconds, rounded up: `Date.parse` drops the microseconds, which would end a lock early. */
function ceilMs(timestamp: string): number {
  return Date.parse(timestamp) + (/\.\d{3}\d*[1-9]/.test(timestamp) ? 1 : 0);
}

/** Whether the lock of a holding created at `createdAt` has expired. Without a creation time, `expiresAfter` never has. */
function hasExpired(lock: Lock, createdAt: string | undefined, now: Date): boolean {
  const deadlines: number[] = [];
  if (lock.expiresAt !== null) deadlines.push(ceilMs(lock.expiresAt));
  if (lock.expiresAfterMs !== null && createdAt !== undefined) {
    deadlines.push(ceilMs(createdAt) + lock.expiresAfterMs);
  }
  return deadlines.some((deadline) => deadline <= now.getTime());
}

function readHoldingView(value: unknown): HoldingView | undefined {
  if (!isRecord(value) || !isRecord(value['account'])) return undefined;
  const owner = readOptionalParty(value['account']['owner']);
  const provider = readOptionalParty(value['account']['provider']);
  const accountId = value['account']['id'];
  const instrumentId = readInstrumentId(value['instrumentId']);
  const amount = nonEmptyString(value['amount']);
  const lock = readLock(value['lock']);
  const meta = readMetadata(value['meta']);
  if (
    owner === undefined ||
    provider === undefined ||
    typeof accountId !== 'string' ||
    instrumentId === undefined ||
    amount === undefined ||
    lock === undefined ||
    meta === undefined
  ) {
    return undefined;
  }
  return { owner, provider, accountId, instrumentId, amount, lock, meta: meta.values };
}

/**
 * The event's views by interface id. A view the ledger could not compute (a `viewStatus.code` other than 0) is `null`,
 * which no reader accepts, so it counts as unreadable and not as absent.
 */
function viewsById(value: unknown): Record<string, unknown> | undefined {
  const payload = optionalPayload(value);
  const entries = payload === null ? [] : payload;
  if (!Array.isArray(entries)) return undefined;
  const views = Object.create(null) as Record<string, unknown>;
  for (const entry of entries as unknown[]) {
    const interfaceId = isRecord(entry) ? nonEmptyString(entry['interfaceId']) : undefined;
    if (!isRecord(entry) || interfaceId === undefined) return undefined;
    const status = entry['viewStatus'];
    const failed = isRecord(status) && status['code'] !== undefined && status['code'] !== 0;
    views[interfaceId] = failed || interfaceId in views ? null : (entry['viewValue'] ?? null);
  }
  return views;
}

/**
 * Reads a holding from a created event of the Ledger JSON API v2: the `createdEvent` of an active contract, or the
 * `CreatedEvent` of an update. Ask for the views of `HOLDING_INTERFACE_ID` and `NFT_INTERFACE_ID` in the query.
 *
 * The ledger returns only the views that the query asks for: an item whose `Nft` view is missing is `invalid` to
 * `readItem`.
 *
 * It checks that the registry signed the contract. It does not check which registries you trust, whether the registry's
 * operators signed, or which package the template comes from.
 */
export function readHoldingEvent(event: unknown, options: ReadHoldingOptions = {}): HoldingReading {
  if (!isRecord(event)) return { status: 'unreadable' };
  const contractId = nonEmptyString(event['contractId']);
  const templateId = nonEmptyString(event['templateId']);
  const signatories = event['signatories'];
  const interfaceViews = viewsById(event['interfaceViews']);
  if (
    contractId === undefined ||
    templateId === undefined ||
    interfaceViews === undefined ||
    !Array.isArray(signatories) ||
    !signatories.every((party): party is string => nonEmptyString(party) !== undefined)
  ) {
    return { status: 'unreadable' };
  }
  const reading = readViewsOf({ contractId, interfaceViews }, HOLDING_INTERFACE_ID, readHoldingView);
  if (reading.status === 'absent') return { status: 'none' };
  if (reading.status === 'unreadable') {
    // The registry may still read when another field does not.
    const admins = Object.entries(interfaceViews)
      .filter(([id]) => qualifiedName(id) === qualifiedName(HOLDING_INTERFACE_ID))
      .map(([, view]) =>
        isRecord(view) && isRecord(view['instrumentId']) ? view['instrumentId']['admin'] : undefined
      );
    const unsigned = admins.some((admin) => typeof admin === 'string' && !signatories.includes(admin));
    return { status: unsigned ? 'unsigned' : 'unreadable' };
  }
  const { lock, ...view } = reading.view;
  if (!signatories.includes(view.instrumentId.admin)) return { status: 'unsigned' };
  const expired =
    options.now !== undefined && lock !== null && hasExpired(lock, readTimestamp(event['createdAt']), options.now);
  return {
    status: 'holding',
    holding: {
      contractId,
      templateId,
      ...view,
      locked: lock !== null && !expired,
      signatories: [...signatories],
      interfaceViews,
    },
  };
}
