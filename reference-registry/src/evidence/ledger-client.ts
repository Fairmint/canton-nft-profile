// SPDX-License-Identifier: Apache-2.0

/**
 * A minimal Ledger JSON API v2 client for the evidence runner and the reviewer-pack verifier. It uses only `fetch` and
 * `crypto.randomUUID`, so it runs in Node 24 and in any runtime with those globals. Every call names the parties it
 * acts or reads as, and asks the `AuthProvider` for the ledger user and token to use for them.
 */

/** The ledger user and bearer token a request is made with. */
export interface LedgerCredentials {
  /** The ledger user the commands are submitted as. Omit it to let the participant take the user from the token. */
  userId?: string;
  /** A bearer token. Omit it for a participant that runs without authentication. */
  token?: string;
}

/**
 * Gives the credentials for a request that acts as (or, for a read, reads as) `parties`. The token must carry the
 * rights the request needs: `actAs` for every acting party, or `readAs` for a read.
 */
export type AuthProvider = (parties: readonly string[]) => LedgerCredentials | Promise<LedgerCredentials>;

/**
 * An `AuthProvider` from fixed credentials per party. A request for several parties (only the creation of the rules,
 * which the registry and its operator sign together) needs the same credentials for all of them: one ledger user that
 * can act as every one of those parties.
 */
export function staticAuth(byParty: Readonly<Record<string, LedgerCredentials>>): AuthProvider {
  return (parties) => {
    const [first, ...rest] = parties;
    if (first === undefined) throw new Error('staticAuth: a request names no party');
    const credentials = byParty[first];
    if (credentials === undefined) throw new Error(`staticAuth: no credentials for party ${first}`);
    for (const party of rest) {
      const other = byParty[party];
      if (other?.userId !== credentials.userId || other?.token !== credentials.token) {
        throw new Error(`staticAuth: ${first} and ${party} act together, so they need the same credentials`);
      }
    }
    return credentials;
  };
}

/** An error the Ledger JSON API answered, with its HTTP status and body. */
export class LedgerApiError extends Error {
  readonly status: number | undefined;
  readonly body: string;
  constructor(message: string, status: number | undefined, body: string) {
    super(message);
    this.name = 'LedgerApiError';
    this.status = status;
    this.body = body;
  }
}

/** The `AuthProvider` gave no credentials for a submission, so nothing was sent to the participant. */
export class CredentialsError extends Error {
  constructor(parties: readonly string[], reason: unknown) {
    super(`no credentials for ${parties.join(', ')}: ${reason instanceof Error ? reason.message : String(reason)}`);
    this.name = 'CredentialsError';
  }
}

/** A created event as the Ledger JSON API v2 reports it (verbose). */
export interface CreatedEvent {
  contractId: string;
  templateId: string;
  packageName: string;
  createArgument: unknown;
  createdEventBlob?: string;
  interfaceViews?: { interfaceId: string; viewValue?: unknown }[];
  signatories?: string[];
}

/** An exercised event (transaction shape `LEDGER_EFFECTS`). */
export interface ExercisedEvent {
  contractId: string;
  templateId: string;
  interfaceId?: string | null;
  choice: string;
  exerciseResult?: unknown;
}

export interface Transaction {
  updateId: string;
  offset: number;
  synchronizerId: string;
  events: { CreatedEvent?: CreatedEvent; ExercisedEvent?: ExercisedEvent; ArchivedEvent?: unknown }[];
}

/** A contract given to a submission as a disclosed contract. */
export interface DisclosedContract {
  templateId: string;
  contractId: string;
  createdEventBlob: string;
  synchronizerId: string;
}

export interface SubmitRequest {
  actAs: string[];
  commands: unknown[];
  disclosedContracts?: DisclosedContract[];
  /** `ACS_DELTA` (the default) reports created and archived contracts; `LEDGER_EFFECTS` also exercised events. */
  shape?: 'ACS_DELTA' | 'LEDGER_EFFECTS';
}

/** A package as the participant names it: what `preferredPackages` returns and what a submission is pinned to. */
export interface PackageReference {
  packageId: string;
  packageName: string;
  packageVersion: string;
}

/** A package that must be vetted by every participant hosting `parties`. */
export interface PackageVettingRequirement {
  packageName: string;
  parties: string[];
}

export interface LedgerClientOptions {
  /** Base URL of the participant's Ledger JSON API v2, e.g. `http://localhost:3975`. */
  url: string;
  auth: AuthProvider;
  /**
   * Package ids every submission prefers (`packageIdSelectionPreference`), so that a command naming a package by name
   * runs exactly these packages and not whatever the participant would pick.
   */
  packageIdSelectionPreference?: readonly string[];
  /**
   * The synchronizer every submission runs on (`synchronizerId` of the commands): the one whose vetting the packages
   * were checked against. Without it the participant picks one per submission.
   */
  synchronizerId?: string;
  fetch?: typeof fetch;
  /** Per-request timeout. */
  timeoutMs?: number;
}

export class LedgerClient {
  private readonly url: string;
  private readonly auth: AuthProvider;
  private readonly packageIdSelectionPreference: readonly string[];
  private readonly synchronizerId: string | undefined;
  private readonly fetchFn: typeof fetch;
  private readonly timeoutMs: number;

  constructor(options: LedgerClientOptions) {
    this.url = options.url.replace(/\/+$/, '');
    this.auth = options.auth;
    this.packageIdSelectionPreference = options.packageIdSelectionPreference ?? [];
    this.synchronizerId = options.synchronizerId;
    this.fetchFn = options.fetch ?? fetch;
    this.timeoutMs = options.timeoutMs ?? 60_000;
  }

  /**
   * Submits commands and waits for the transaction. Every created event of the transaction that the acting parties see
   * carries its created-event blob. Throws a `CredentialsError` if it fails before anything is sent.
   */
  async submit(request: SubmitRequest): Promise<Transaction> {
    let credentials: LedgerCredentials;
    try {
      credentials = await this.auth(request.actAs);
    } catch (error) {
      throw new CredentialsError(request.actAs, error);
    }
    const response = (await this.request(credentials, 'POST', '/v2/commands/submit-and-wait-for-transaction', {
      commands: {
        commands: request.commands,
        commandId: crypto.randomUUID(),
        ...(credentials.userId !== undefined && { userId: credentials.userId }),
        actAs: request.actAs,
        readAs: [],
        disclosedContracts: request.disclosedContracts ?? [],
        ...(this.packageIdSelectionPreference.length > 0 && {
          packageIdSelectionPreference: [...this.packageIdSelectionPreference],
        }),
        ...(this.synchronizerId !== undefined && { synchronizerId: this.synchronizerId }),
      },
      transactionFormat: {
        eventFormat: {
          filtersByParty: Object.fromEntries(
            request.actAs.map((party) => [
              party,
              { cumulative: [{ identifierFilter: { WildcardFilter: { value: { includeCreatedEventBlob: true } } } }] },
            ])
          ),
          verbose: true,
        },
        transactionShape: `TRANSACTION_SHAPE_${request.shape ?? 'ACS_DELTA'}`,
      },
    })) as { transaction?: Transaction };
    if (!response?.transaction) throw new LedgerApiError('submit: no transaction in the response', 200, '');
    return response.transaction;
  }

  /**
   * The package the participant would use for each requirement: for each package name, the newest version that every
   * participant hosting the requirement's parties has vetted, on `synchronizerId` when given (else on a synchronizer
   * the participant picks), and the synchronizer the answer holds for. The request is made with `asParty`'s
   * credentials. A requirement no common version meets makes the participant refuse the whole request.
   */
  async preferredPackages(
    asParty: string,
    requirements: readonly PackageVettingRequirement[],
    synchronizerId?: string
  ): Promise<{ packageReferences: PackageReference[]; synchronizerId: string }> {
    const credentials = await this.auth([asParty]);
    const response = (await this.request(credentials, 'POST', '/v2/interactive-submission/preferred-packages', {
      packageVettingRequirements: requirements.map(({ packageName, parties }) => ({ packageName, parties })),
      ...(synchronizerId !== undefined && { synchronizerId }),
    })) as { packageReferences?: unknown; synchronizerId?: unknown };
    if (!Array.isArray(response?.packageReferences)) {
      throw new LedgerApiError('preferred-packages: no packageReferences in the response', 200, '');
    }
    if (typeof response.synchronizerId !== 'string' || response.synchronizerId === '') {
      throw new LedgerApiError('preferred-packages: no synchronizerId in the response', 200, '');
    }
    const packageReferences = response.packageReferences.map((reference: unknown) => {
      const { packageId, packageName, packageVersion } = (reference ?? {}) as Record<string, unknown>;
      if (!isNonEmptyString(packageId) || !isNonEmptyString(packageName) || !isNonEmptyString(packageVersion)) {
        throw new LedgerApiError('preferred-packages: a package reference is incomplete', 200, '');
      }
      return { packageId, packageName, packageVersion };
    });
    return { packageReferences, synchronizerId: response.synchronizerId };
  }

  /**
   * The active contracts `party` sees that match one identifier filter, with their created-event blobs and, for an
   * interface filter, their interface views.
   */
  async activeContracts(
    party: string,
    filter: { template: string } | { interface: string }
  ): Promise<{ event: CreatedEvent; synchronizerId: string }[]> {
    const credentials = await this.auth([party]);
    const end = (await this.request(credentials, 'GET', '/v2/state/ledger-end')) as { offset?: number };
    if (typeof end.offset !== 'number') throw new LedgerApiError('ledger-end: no offset in the response', 200, '');
    const identifierFilter =
      'template' in filter
        ? { TemplateFilter: { value: { templateId: filter.template, includeCreatedEventBlob: true } } }
        : {
            InterfaceFilter: {
              value: { interfaceId: filter.interface, includeInterfaceView: true, includeCreatedEventBlob: true },
            },
          };
    const items = (await this.request(credentials, 'POST', '/v2/state/active-contracts', {
      activeAtOffset: end.offset,
      eventFormat: { filtersByParty: { [party]: { cumulative: [{ identifierFilter }] } }, verbose: true },
    })) as { contractEntry?: { JsActiveContract?: { createdEvent: CreatedEvent; synchronizerId: string } } }[];
    if (!Array.isArray(items)) throw new LedgerApiError('active-contracts: the response is not a list', 200, '');
    return items.flatMap((item) => {
      const active = item.contractEntry?.JsActiveContract;
      return active === undefined ? [] : [{ event: active.createdEvent, synchronizerId: active.synchronizerId }];
    });
  }

  private async request(
    credentials: LedgerCredentials,
    method: 'GET' | 'POST',
    path: string,
    body?: unknown
  ): Promise<unknown> {
    const headers: Record<string, string> = { accept: 'application/json' };
    if (credentials.token !== undefined && credentials.token !== '') {
      headers.authorization = `Bearer ${credentials.token}`;
    }
    if (body !== undefined) headers['content-type'] = 'application/json';
    let response: Response;
    try {
      response = await this.fetchFn(`${this.url}${path}`, {
        method,
        headers,
        ...(body !== undefined && { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      throw new LedgerApiError(
        `${method} ${path}: ${error instanceof Error ? error.message : String(error)}`,
        undefined,
        ''
      );
    }
    const text = await response.text();
    if (!response.ok) {
      throw new LedgerApiError(
        `${method} ${path}: HTTP ${response.status} ${text.slice(0, 2000)}`,
        response.status,
        text
      );
    }
    try {
      return text === '' ? undefined : (JSON.parse(text) as unknown);
    } catch {
      throw new LedgerApiError(`${method} ${path}: the response is not JSON`, response.status, text);
    }
  }
}

const isNonEmptyString = (value: unknown): value is string => typeof value === 'string' && value !== '';

/** The created events of a transaction. */
export function createdEvents(transaction: Transaction): CreatedEvent[] {
  return transaction.events.flatMap((event) => (event.CreatedEvent === undefined ? [] : [event.CreatedEvent]));
}

/** Retries `action` until it succeeds or `timeoutMs` passes, for state another participant or reader sees late. */
export async function eventually<T>(action: () => Promise<T>, timeoutMs: number, intervalMs = 2_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      return await action();
    } catch (error) {
      if (Date.now() + intervalMs > deadline) throw error;
      await new Promise((resolve) => setTimeout(resolve, intervalMs));
    }
  }
}
