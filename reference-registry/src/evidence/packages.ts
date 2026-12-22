// SPDX-License-Identifier: Apache-2.0

/**
 * Which package versions an evidence run or a verification runs, and on which synchronizer. A command names its
 * templates by package name (`#NftProfileReference-v01:...`), so without a check the participant would run whatever
 * version it prefers. Before any write, the runner and the verifier ask the participant which version it would use for
 * their parties, refuse one this code does not work with, and then pin every submission to the package ids they found
 * (`packageIdSelectionPreference`) and to the synchronizer the answer holds for (`synchronizerId`). The report records
 * those ids and the synchronizer, so a reviewer knows exactly which code the evidence ran, and where.
 *
 * This module uses only `fetch`, through `LedgerClient`.
 */

import { LedgerApiError, type LedgerClient, type PackageReference } from './ledger-client.ts';

/**
 * A package this code needs, the parties that must all have it vetted, and the versions it works with: `minVersion` or
 * newer, or only the build `exactPackageId` of `exactVersion`, for an interface package: a Daml interface is identified
 * by its package id and cannot be upgraded.
 */
export type PackageRequirement = { packageName: string; parties: string[] } & (
  | { minVersion: string }
  | {
      exactVersion: string;
      exactPackageId: string;
      /** Why no other package works, for the problem a mismatch reports. */
      reason: string;
    }
);

/** What the participant would run for a list of requirements, and the synchronizer its answer holds for. */
export interface ResolvedPackages {
  /** One package per requirement, in the order of the requirements. */
  references: PackageReference[];
  synchronizerId: string;
}

/**
 * Thrown when the participant would run a package version the code does not work with, cannot name one, or answers for
 * another synchronizer than the one asked for.
 */
export class PackageResolutionError extends Error {
  readonly problems: string[];
  constructor(problems: string[]) {
    super(`package resolution failed: ${problems.join('; ')}`);
    this.name = 'PackageResolutionError';
    this.problems = problems;
  }
}

const VERSION = /^\d+(\.\d+)*$/;

/**
 * Compares two Daml package versions (dot-separated non-negative integers, as `daml.yaml` requires): negative when `a`
 * is older, positive when newer, 0 when equal. `1.0` and `1.0.0` are equal. Throws on anything else.
 */
export function compareVersions(a: string, b: string): number {
  for (const version of [a, b]) {
    if (!VERSION.test(version)) throw new Error(`not a Daml package version: ${JSON.stringify(version)}`);
  }
  const left = a.split('.').map(Number);
  const right = b.split('.').map(Number);
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0);
    if (difference !== 0) return Math.sign(difference);
  }
  return 0;
}

/**
 * The problems of the participant's answer for one requirement: none when it names the package at `minVersion` or
 * newer, or exactly the package `exactPackageId` at `exactVersion`, compared as written (`1.0.0` is not `1.0`: they are
 * two packages).
 */
export function packageProblems(requirement: PackageRequirement, reference: PackageReference | undefined): string[] {
  if (reference === undefined) return [`${requirement.packageName}: the participant named no version`];
  const wanted = 'exactVersion' in requirement ? requirement.exactVersion : requirement.minVersion;
  let comparison: number;
  try {
    comparison = compareVersions(reference.packageVersion, wanted);
  } catch (error) {
    return [`${requirement.packageName}: ${error instanceof Error ? error.message : String(error)}`];
  }
  const { packageName } = requirement;
  const parties = requirement.parties.join(', ');
  const runs = `${packageName}: the participant would run v${reference.packageVersion} (${reference.packageId})`;
  if ('exactVersion' in requirement) {
    // The exact version as written: `1.0` and `1.0.0` compare equal but are different packages, with different ids.
    if (reference.packageVersion === wanted) {
      if (reference.packageId === requirement.exactPackageId) return [];
      return [
        `${runs}, another build of that version than ${requirement.exactPackageId}, the only one this code works ` +
          `with: ${requirement.reason}`,
      ];
    }
    return [
      `${runs}, not v${wanted}, the only version this code works with: ${requirement.reason}; ` +
        `v${wanted} must be the newest version vetted for ${parties}`,
    ];
  }
  if (comparison < 0) {
    return [`${runs}, older than v${wanted}, the oldest this code works with; vet v${wanted} or newer for ${parties}`];
  }
  return [];
}

/**
 * Whether a failed preferred-packages request is the participant's answer that no version fits, rather than a failure
 * to ask. Only an HTTP 400 counts: a refusal to select is a client error, and the exact Canton error code is not
 * checked. Every other status is a failure to ask and is thrown as it is: authentication (401), permission (403), a
 * missing endpoint (404), a timeout (408), a conflict (409), throttling (429) and any server error. A 400 is not always
 * about vetting (a malformed party id is one too), so the problem quotes the participant's answer.
 */
function isSelectionRefusal(error: unknown): boolean {
  return error instanceof LedgerApiError && error.status === 400;
}

/**
 * The package the participant would run for each requirement, in the order given, each checked against the versions it
 * allows, and the synchronizer the answer holds for. Asks with `asParty`'s credentials, for `synchronizerId` when given
 * (else the participant picks one), and refuses an answer for another synchronizer than the one asked for. Throws
 * `PackageResolutionError` with every problem; a participant that finds no version every party's participant has vetted
 * refuses the request with HTTP 400, and that refusal becomes one problem. Any other failure (credentials, throttling,
 * transport, a malformed answer) is thrown as it is, so it is not mistaken for vetting.
 */
export async function resolvePackages(
  ledger: LedgerClient,
  asParty: string,
  requirements: readonly PackageRequirement[],
  synchronizerId?: string
): Promise<ResolvedPackages> {
  let answer: { packageReferences: PackageReference[]; synchronizerId: string };
  try {
    answer = await ledger.preferredPackages(asParty, requirements, synchronizerId);
  } catch (error) {
    if (!isSelectionRefusal(error)) throw error;
    const names = requirements.map((requirement) => requirement.packageName).join(', ');
    throw new PackageResolutionError([
      `${names}: the participant found no vetted version for the parties: ${
        error instanceof Error ? error.message : String(error)
      }`,
    ]);
  }
  if (synchronizerId !== undefined && answer.synchronizerId !== synchronizerId) {
    throw new PackageResolutionError([
      `the participant answered for synchronizer ${answer.synchronizerId}, not ${synchronizerId}, the one asked for`,
    ]);
  }
  const resolved = requirements.map((requirement) => ({
    requirement,
    reference: answer.packageReferences.find((candidate) => candidate.packageName === requirement.packageName),
  }));
  const problems = resolved.flatMap(({ requirement, reference }) => packageProblems(requirement, reference));
  if (problems.length > 0) throw new PackageResolutionError(problems);
  return {
    references: resolved.map(({ reference }) => reference as PackageReference),
    synchronizerId: answer.synchronizerId,
  };
}

/**
 * The problems of the participant's answer for a caller that pins the packages, for example to the ones a plan
 * reported: none when both name the same package ids. The version is not enough: two builds of one version are two
 * packages, with different ids. A resolved package the pin does not name is a problem, as is a pinned one that was not
 * resolved, so a partial pin never passes for a full one.
 */
export function pinProblems(resolved: readonly PackageReference[], pinned: readonly PackageReference[]): string[] {
  const problems: string[] = [];
  for (const { packageName, packageVersion, packageId } of resolved) {
    const pins = pinned.filter((candidate) => candidate.packageName === packageName);
    if (pins.length === 0) {
      problems.push(`${packageName}: the run is pinned to a list of packages that does not name it`);
    }
    for (const pin of pins) {
      if (pin.packageId === packageId) continue;
      problems.push(
        `${packageName}: the participant would now run v${packageVersion} (${packageId}), not v${pin.packageVersion} ` +
          `(${pin.packageId}), the package the run is pinned to`
      );
    }
  }
  for (const { packageName, packageId } of pinned) {
    if (resolved.some((reference) => reference.packageName === packageName)) continue;
    problems.push(`${packageName}: the run is pinned to it (${packageId}) but does not use it`);
  }
  return problems;
}

/** The package ids to pin submissions to. */
export function packageIds(references: readonly PackageReference[]): string[] {
  return references.map((reference) => reference.packageId);
}

/** The package id of a verbose template id (`<packageId>:<module>:<entity>`). */
export function packageIdOf(templateId: string): string {
  return templateId.split(':')[0] ?? '';
}
