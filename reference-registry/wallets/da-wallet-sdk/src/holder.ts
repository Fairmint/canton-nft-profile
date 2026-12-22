// SPDX-License-Identifier: Apache-2.0

/**
 * A holder wallet built on Digital Asset's `@canton-network/wallet-sdk` (Token Standard V2), and nothing written for
 * NFTs. It holds one party, that party's own Ledger API connection, and a registry URL:
 *
 * - It finds offers and holdings through the SDK (`token.v2.transfer.pending`, `token.v2.utxos.list`);
 * - It answers an offer with `token.v2.transfer.accept` (V2 `TransferInstruction_Accept`), or `token.v1.transfer.accept`
 *   for the CIP-0056 comparison;
 * - It sends an item with `token.v2.transfer.create`, which resolves the instrument through the registry's
 *   `listInstruments`, or with the SDK's lower-level `TokenStandardService.v2.transfer.createTransfer`, which takes the
 *   instrument admin from `/registry/metadata/v1/info` and so also reaches unlisted items;
 * - It submits every command with `ledger.internal.submit`, `actAs` its party only, with exactly the disclosed contracts
 *   the SDK returned from the registry.
 *
 * The registry is reached only over HTTP, through the SDK's own registry client, with no credentials (`registryAuth:
 * 'none'`), so the wallet's ledger token never goes to the registry.
 */

import { CustomLogAdapter, LedgerProvider, SDK, type LogContext } from '@canton-network/wallet-sdk';
import { TokenStandardService } from '@canton-network/core-token-standard-service';

/** The SDK package names and versions this adapter is pinned to (package.json pins them exactly). */
export const WALLET = {
  name: '@canton-network/wallet-sdk',
  version: '1.7.0',
  service: '@canton-network/core-token-standard-service@2.4.0',
} as const;

export interface HolderOptions {
  /** The holder's participant, for example LocalNet's app-user participant `http://localhost:2975`. */
  ledgerApiUrl: string;
  /** A Ledger API token for a user that can act as `party` (and, for this test, nothing else). */
  token: string;
  party: string;
  /** The registry's base URL, as `/registry/...` paths hang off it. */
  registryUrl: string;
  /** Where the SDK's warnings and errors go. */
  log?: (line: string) => void;
}

/** A command and its disclosed contracts, as every SDK token call returns them. */
type Prepared = [command: unknown, disclosedContracts: unknown[]];

/** The prefetched factory and choice context `createTransfer` accepts in place of a registry call. */
export interface PrefetchedFactory {
  factoryId: string;
  choiceContext: {
    choiceContextData: { values: Record<string, unknown> };
    disclosedContracts: { templateId: string; contractId: string; createdEventBlob: string; synchronizerId: string }[];
  };
}

export interface Submitted {
  updateId: string;
  /** The interface the command was exercised on, as the SDK set it. */
  interfaceId: string;
  choice: string;
  /** The template ids of the disclosed contracts the registry returned and the SDK passed on. */
  disclosed: string[];
  /** The transfer's `meta` keys the SDK set, for a transfer. */
  transferMetaKeys?: string[];
}

/** A registry that answers no credentials, as `registryAuth: 'none'` does inside the SDK. */
const NO_REGISTRY_AUTH = {
  getAccessToken: async () => '',
  getAuthContext: async () => ({ accessToken: '', userId: '' }),
};

function exercise(command: unknown): {
  templateId: string;
  contractId: string;
  choice: string;
  choiceArgument: { transfer?: { meta?: { values?: Record<string, unknown> } } };
} {
  const wrapped = command as { ExerciseCommand?: unknown };
  return (wrapped.ExerciseCommand ?? command) as ReturnType<typeof exercise>;
}

/** The SDK's error for a failed call: an SDKError, the registry's parsed error body, or the Ledger API's error. */
export function describeError(error: unknown): string {
  if (error instanceof Error) {
    const cause = (error as { cause?: unknown; originalError?: unknown }).cause;
    return cause === undefined ? error.message : `${error.message} (cause: ${describeError(cause)})`;
  }
  return typeof error === 'string' ? error : JSON.stringify(error);
}

export class DaWalletSdkHolder {
  readonly party: string;
  readonly registryUrl: URL;
  private readonly sdk: Awaited<ReturnType<typeof DaWalletSdkHolder.createSdk>>;
  private readonly service: TokenStandardService;
  private adminPromise: Promise<string> | undefined;

  private constructor(party: string, registryUrl: URL, sdk: DaWalletSdkHolder['sdk'], service: TokenStandardService) {
    this.party = party;
    this.registryUrl = registryUrl;
    this.sdk = sdk;
    this.service = service;
  }

  private static async createSdk(options: HolderOptions) {
    const auth = { method: 'static' as const, token: options.token };
    const log = options.log ?? (() => {});
    return SDK.create({
      auth,
      ledgerClientUrl: options.ledgerApiUrl,
      logAdapter: new CustomLogAdapter((level: string, ctx: LogContext, message?: string) => {
        if (level === 'warn' || level === 'error') log(`[wallet-sdk ${level}] ${message ?? ''} ${JSON.stringify(ctx)}`);
      }),
      token: { auth, registries: [options.registryUrl], registryAuth: 'none' },
    });
  }

  static async connect(options: HolderOptions): Promise<DaWalletSdkHolder> {
    const sdk = await DaWalletSdkHolder.createSdk(options);
    // The lower-level service the SDK's token namespace wraps, on the same ledger connection.
    const ledgerProvider = new LedgerProvider({
      baseUrl: options.ledgerApiUrl,
      accessTokenProvider: {
        getAccessToken: async () => options.token,
        getAuthContext: async () => ({ accessToken: options.token, userId: '' }),
      },
    });
    const service = new TokenStandardService(ledgerProvider, NO_REGISTRY_AUTH, false);
    return new DaWalletSdkHolder(options.party, new URL(options.registryUrl), sdk, service);
  }

  /**
   * The registry's instrument admin, from `/registry/metadata/v1/info`, read once it succeeds. The SDK's pending and
   * holding queries are party-wide, so an instrument is matched by admin and id, never by id alone: another registry
   * may use the same id.
   */
  private instrumentAdmin(): Promise<string> {
    // A failed lookup is not kept, so the next call asks the registry again.
    this.adminPromise ??= this.service.getInstrumentAdmin(this.registryUrl).catch((error: unknown) => {
      this.adminPromise = undefined;
      throw error;
    });
    return this.adminPromise;
  }

  /** The pending V2 transfer instructions (mint offers and transfers) of one instrument, through `pending`. */
  async pendingOf(instrumentId: string): Promise<{ contractId: string; view: unknown }[]> {
    const pending = await this.sdk.token.v2.transfer.pending(this.party);
    const admin = await this.instrumentAdmin();
    return pending
      .filter((contract) => {
        const instrument = contract.interfaceViewValue.transfer.instrumentId;
        return instrument.admin === admin && instrument.id === instrumentId;
      })
      .map((contract) => ({ contractId: contract.contractId, view: contract.interfaceViewValue }));
  }

  /** The pending V1 transfer instructions of one instrument, through `token.v1.transfer.pending`. */
  async pendingV1Of(instrumentId: string): Promise<string[]> {
    const pending = await this.sdk.token.v1.transfer.pending(this.party);
    const admin = await this.instrumentAdmin();
    return pending
      .filter((contract) => {
        const instrument = contract.interfaceViewValue.transfer.instrumentId;
        return instrument.admin === admin && instrument.id === instrumentId;
      })
      .map((contract) => contract.contractId);
  }

  /**
   * This party's holdings of one instrument through the V2 holding interface (`token.v2.utxos.list`). One query, one
   * snapshot: each holding's lock status comes from the SDK's own `TokenStandardService.isHoldingLocked`.
   */
  async holdingsOf(instrumentId: string, includeLocked = false): Promise<{ contractId: string; locked: boolean }[]> {
    const all = await this.sdk.token.v2.utxos.list({ partyId: this.party, includeLocked: true });
    const admin = await this.instrumentAdmin();
    const now = new Date();
    return all
      .filter(
        (h) =>
          h.interfaceViewValue.instrumentId.admin === admin && h.interfaceViewValue.instrumentId.id === instrumentId
      )
      .filter((h) => h.interfaceViewValue.account.owner === this.party)
      .map((h) => ({ contractId: h.contractId, locked: TokenStandardService.isHoldingLocked(h, now) }))
      .filter((h) => includeLocked || !h.locked);
  }

  /** Accepts a transfer instruction through V2: `token.v2.transfer.accept(cid, [party], registryUrl)`. */
  async accept(instructionCid: string): Promise<Submitted> {
    return this.submit(await this.sdk.token.v2.transfer.accept(instructionCid, [this.party], this.registryUrl));
  }

  /** Accepts a transfer instruction through CIP-0056 V1: `token.v1.transfer.accept({ ... })`. */
  async acceptV1(instructionCid: string): Promise<Submitted> {
    return this.submit(
      await this.sdk.token.v1.transfer.accept({ transferInstructionCid: instructionCid, registryUrl: this.registryUrl })
    );
  }

  /**
   * Prepares a V2 transfer with the high-level `token.v2.transfer.create`, which looks the item up in
   * `listInstruments`.
   */
  async prepareTransfer(instrumentId: string, receiver: string): Promise<Prepared> {
    return this.sdk.token.v2.transfer.create({
      sender: this.party,
      recipient: receiver,
      amount: '1',
      instrumentId,
      registryUrl: this.registryUrl,
    });
  }

  /**
   * Prepares a V2 transfer with the SDK's lower-level `TokenStandardService.v2.transfer.createTransfer`, with the admin
   * the registry publishes at `/registry/metadata/v1/info`. With `prefetched`, the SDK uses that factory and context
   * and does not call the registry's transfer factory.
   */
  async prepareTransferDirect(
    instrumentId: string,
    receiver: string,
    prefetched?: PrefetchedFactory
  ): Promise<Prepared> {
    const admin = await this.instrumentAdmin();
    const account = (owner: string) => ({ owner, provider: null, id: '' });
    return this.service.v2.transfer.createTransfer(
      {
        sender: account(this.party),
        receiver: account(receiver),
        amount: '1',
        instrumentAdmin: admin,
        instrumentId,
        actors: [this.party],
      },
      this.registryUrl,
      prefetched as Parameters<TokenStandardService['v2']['transfer']['createTransfer']>[2]
    ) as Promise<Prepared>;
  }

  /** The factory and context a prepared transfer carries, to pass back as `prefetched`. */
  static prefetchedOf(prepared: Prepared): PrefetchedFactory {
    const command = exercise(prepared[0]);
    const extraArgs = (command.choiceArgument as { extraArgs: { context: { values: Record<string, unknown> } } })
      .extraArgs;
    return {
      factoryId: command.contractId,
      choiceContext: {
        choiceContextData: extraArgs.context,
        disclosedContracts: prepared[1] as PrefetchedFactory['choiceContext']['disclosedContracts'],
      },
    };
  }

  /** Submits a prepared command as this party only (`actAs: [party]`, no `readAs`) with its disclosed contracts. */
  async submit(prepared: Prepared): Promise<Submitted> {
    const [command, disclosedContracts] = prepared;
    const wrapped = (command as { ExerciseCommand?: unknown }).ExerciseCommand ? command : { ExerciseCommand: command };
    const result = await this.sdk.ledger.internal.submit({
      commands: [wrapped] as never,
      actAs: [this.party],
      disclosedContracts: disclosedContracts as never,
    });
    const exercised = exercise(command);
    const metaKeys = exercised.choiceArgument.transfer?.meta?.values;
    return {
      updateId: result.updateId,
      interfaceId: exercised.templateId,
      choice: exercised.choice,
      disclosed: (disclosedContracts as { templateId: string }[]).map((d) => d.templateId),
      ...(metaKeys !== undefined && { transferMetaKeys: Object.keys(metaKeys) }),
    };
  }

  /** The interface and choice a prepared command exercises, and its transfer `meta`, without submitting it. */
  static describe(prepared: Prepared): { interfaceId: string; choice: string; transferMeta?: unknown } {
    const command = exercise(prepared[0]);
    return {
      interfaceId: command.templateId,
      choice: command.choice,
      ...(command.choiceArgument.transfer?.meta !== undefined && {
        transferMeta: command.choiceArgument.transfer.meta,
      }),
    };
  }
}
