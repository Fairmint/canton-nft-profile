// SPDX-License-Identifier: Apache-2.0

/**
 * The Milestone 1 evidence runner and the reviewer-pack verifier of the reference package. These modules use only
 * `fetch` and `crypto.randomUUID`, and import only `../daml.ts` from the registry. `inProcessRegistry`
 * (`./in-process.ts`) answers the registry's API in the same process; it imports the registry server.
 */

export {
  CredentialsError,
  LedgerApiError,
  LedgerClient,
  staticAuth,
  type AuthProvider,
  type LedgerClientOptions,
  type LedgerCredentials,
  type PackageReference,
  type PackageVettingRequirement,
} from './ledger-client.ts';
export {
  PackageResolutionError,
  compareVersions,
  packageIdOf,
  packageProblems,
  pinProblems,
  resolvePackages,
  type PackageRequirement,
  type ResolvedPackages,
} from './packages.ts';
export {
  collectionIdProblems,
  nftHoldingProblems,
  nftMetaProblems,
  publicFetchProblems,
  type PublicFetchResult,
} from './public-fetch.ts';
export { httpRegistry, type RegistryTransport } from './registry-client.ts';
export {
  DEFAULT_COLLECTIONS,
  EVIDENCE_FORMAT,
  EVIDENCE_PLAN_FORMAT,
  EvidenceError,
  REVIEWER_PACK_FORMAT,
  evidenceRequirements,
  planEvidence,
  runEvidence,
  type EvidenceItem,
  type EvidenceOptions,
  type EvidenceParties,
  type EvidencePlan,
  type PlanOptions,
  type EvidenceReport,
  type EvidenceStep,
  type Refusal,
  type ReviewerPack,
} from './runner.ts';
export {
  NFT_INTERFACE,
  VERIFICATION_REPORT_FORMAT,
  formatVerificationReport,
  itemClaimProblems,
  packSynchronizer,
  submissionOutcomeOf,
  parseReviewerPack,
  verifierRequirements,
  verifyReviewerPack,
  type ItemVerification,
  type SubmissionOutcome,
  type VerificationReport,
  type VerifyOptions,
} from './verify.ts';
