// SPDX-License-Identifier: Apache-2.0

/**
 * Reading `Nft` and `Credential` views from untrusted JSON, as the JSON Ledger API v2 encodes them. Each reader checks
 * every field and returns `undefined` for a value that does not read, rather than throwing.
 *
 * A view is the contract's own claim, and `Credential_Get` returns no signatories, so a view alone proves nothing:
 * trust comes from who signed the contract. `readHoldingEvent` checks that the registry did.
 */
import type {
  CredentialClaim,
  CredentialView,
  InstrumentId,
  Metadata,
  NftMode,
  NftUniqueness,
  NftView,
} from './types.ts';

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined;
}

const MODES: readonly NftMode[] = ['NftMode_Transferable', 'NftMode_Soulbound'];
const UNIQUENESS: readonly NftUniqueness[] = ['NftUniqueness_Enforced', 'NftUniqueness_Policy'];

/** One of `options` (never an inherited name such as `constructor`), or undefined. */
function oneOf<T extends string>(options: readonly T[], value: unknown): T | undefined {
  return options.find((option) => option === value);
}

/** `{admin, id}` when both are non-empty strings, else undefined. */
export function readInstrumentId(value: unknown): InstrumentId | undefined {
  if (!isRecord(value)) return undefined;
  const admin = nonEmptyString(value['admin']);
  const id = nonEmptyString(value['id']);
  return admin !== undefined && id !== undefined ? { admin, id } : undefined;
}

const TIMESTAMP_PATTERN =
  /^(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,9})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/;

/** An RFC 3339 timestamp of a real calendar day, or undefined. */
export function readTimestamp(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const match = TIMESTAMP_PATTERN.exec(value);
  if (!match || Number.isNaN(Date.parse(value))) return undefined;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = month === 2 ? (leap ? 29 : 28) : [4, 6, 9, 11].includes(month) ? 30 : 31;
  return day <= days ? value : undefined;
}

/**
 * A Daml `Optional`'s payload, accepting both JSON encodings: the Ledger JSON API's (`null` or absent for None, the
 * value itself for Some) and the tagged one (`{tag: 'None'}`, `{tag: 'Some', value}`). `null` means None, and
 * `undefined` a `Some` without a value, which is malformed.
 */
export function optionalPayload(value: unknown): unknown {
  if (value === null || value === undefined) return null;
  if (isRecord(value) && value['tag'] === 'None') return null;
  if (isRecord(value) && value['tag'] === 'Some') return value['value'] ?? undefined;
  return value;
}

/** `Optional Time`: null, a timestamp, or undefined when it is neither. */
function readOptionalTime(value: unknown): string | null | undefined {
  const payload = optionalPayload(value);
  return payload === null ? null : readTimestamp(payload);
}

/**
 * `MetadataV1.Metadata` (`{values: {key: string}}`), or undefined. The values live in a null-prototype record, so a key
 * such as `__proto__` stays data.
 */
export function readMetadata(value: unknown): Metadata | undefined {
  if (!isRecord(value) || !isRecord(value['values'])) return undefined;
  const values = Object.create(null) as Record<string, string>;
  for (const [key, entry] of Object.entries(value['values'])) {
    if (typeof entry !== 'string') return undefined;
    Object.defineProperty(values, key, {
      value: entry,
      enumerable: true,
      configurable: true,
      writable: true,
    });
  }
  return { values };
}

/**
 * An `NftView` (`{mode: 'NftMode_Soulbound', uniqueness: 'NftUniqueness_Policy' | null, revocable: true | null,
 * supersedes: {admin, id} | null}`), or undefined when it does not read. An absent optional field reads as `null`, and
 * an Optional may also use the tagged encoding.
 */
export function readNftView(value: unknown): NftView | undefined {
  if (!isRecord(value)) return undefined;
  const mode = oneOf(MODES, value['mode']);
  const rawUniqueness = optionalPayload(value['uniqueness']);
  const uniqueness = rawUniqueness === null ? null : oneOf(UNIQUENESS, rawUniqueness);
  const revocable = optionalPayload(value['revocable']);
  const rawSupersedes = optionalPayload(value['supersedes']);
  const supersedes = rawSupersedes === null ? null : readInstrumentId(rawSupersedes);
  if (
    mode === undefined ||
    uniqueness === undefined ||
    (revocable !== null && typeof revocable !== 'boolean') ||
    supersedes === undefined
  ) {
    return undefined;
  }
  return { mode, uniqueness, revocable, supersedes };
}

function readClaim(value: unknown): CredentialClaim | undefined {
  if (!isRecord(value)) return undefined;
  const rawSubject = optionalPayload(value['subject']);
  const subject = rawSubject === null ? null : nonEmptyString(rawSubject);
  const property = nonEmptyString(value['property']);
  const claimValue = value['value'];
  if (subject === undefined || property === undefined || typeof claimValue !== 'string') {
    return undefined;
  }
  return { subject, property, value: claimValue };
}

function readPartyGroups(value: unknown): string[][] | undefined {
  if (!Array.isArray(value)) return undefined;
  const groups: string[][] = [];
  for (const group of value as unknown[]) {
    if (!Array.isArray(group) || !group.every((party) => nonEmptyString(party) !== undefined)) {
      return undefined;
    }
    groups.push([...(group as string[])]);
  }
  return groups;
}

/** A `CredentialView`, or undefined when any field is missing or malformed. Its fields are checked for shape only. */
export function readCredentialView(value: unknown): CredentialView | undefined {
  if (!isRecord(value)) return undefined;
  const admin = nonEmptyString(value['admin']);
  const issuer = nonEmptyString(value['issuer']);
  const holder = nonEmptyString(value['holder']);
  const rawClaims = value['claims'];
  const claims = Array.isArray(rawClaims) ? (rawClaims as unknown[]).map(readClaim) : undefined;
  const validFrom = readOptionalTime(value['validFrom']);
  const validUntil = readOptionalTime(value['validUntil']);
  const createdAt = readOptionalTime(value['createdAt']);
  const expiresAt = readOptionalTime(value['expiresAt']);
  const revokableBy = readPartyGroups(value['revokableBy']);
  const meta = readMetadata(value['meta']);
  if (
    admin === undefined ||
    issuer === undefined ||
    holder === undefined ||
    claims === undefined ||
    claims.includes(undefined) ||
    validFrom === undefined ||
    validUntil === undefined ||
    createdAt === undefined ||
    expiresAt === undefined ||
    revokableBy === undefined ||
    meta === undefined
  ) {
    return undefined;
  }
  return {
    admin,
    issuer,
    holder,
    claims: claims.filter((claim): claim is CredentialClaim => claim !== undefined),
    validFrom,
    validUntil,
    createdAt,
    expiresAt,
    revokableBy,
    meta,
  };
}

/**
 * The value of the claim `property` about `subject` (`null`: about the holder), or undefined when there is none. The
 * standard allows one claim per subject and property: with more than one it is undefined too, as none can be
 * preferred.
 */
export function credentialClaim(
  credential: Pick<CredentialView, 'claims'>,
  property: string,
  subject: string | null = null
): string | undefined {
  const matches = credential.claims.filter((claim) => claim.property === property && claim.subject === subject);
  return matches.length === 1 ? matches[0]?.value : undefined;
}

/** Whether the holder alone may revoke the credential (`revokableBy` has a group of just the holder). */
export function holderCanRevokeCredential(credential: Pick<CredentialView, 'holder' | 'revokableBy'>): boolean {
  return credential.revokableBy.some(
    (group) => group.length > 0 && group.every((party) => party === credential.holder)
  );
}
