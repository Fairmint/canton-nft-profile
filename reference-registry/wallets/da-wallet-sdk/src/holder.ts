// SPDX-License-Identifier: Apache-2.0

/**
 * A holder wallet built on Digital Asset's `@canton-network/wallet-sdk` (Token Standard V2), with nothing written for
 * NFTs. It holds one party, that party's own Ledger API connection, and a registry URL.
 *
 * The registry is reached only over HTTP, through the SDK's own registry client, with no credentials (`registryAuth:
 * 'none'`), so the wallet's ledger token never goes to the registry.
 */

import { CustomLogAdapter, LedgerProvider, SDK, type LogContext } from '@canton-network/wallet-sdk';
import { TokenStandardService } from '@canton-network/core-token-standard-service';

/** Must match the exact versions pinned in package.json. */
export const WALLET = {
  name: '@canton-network/wallet-sdk',
  version: '1.9.0',
  service: '@canton-network/core-token-standard-service@2.9.0',
} as const;

export interface HolderOptions {
  /** The holder's participant, for example LocalNet's app-user participant `http://localhost:2975`. */
  ledgerApiUrl: string;
  /**
   * A Ledger API token for a user that can act as `party` (and, for this test, nothing else), or a function that
   * returns a current one. Called before every request, so that a run can outlast one token.
   */
  token: string | (() => Promise<string>);
  party: string;
  /** The registry's base URL, as `/registry/...` paths hang off it. */
  registryUrl: string;
  /** Where the SDK's warnings and errors go. */
  log?: (line: string) => void;
}

/** A token-standard V2 account. */
export interface Account {
  owner: string | null;
  provider: string | null;
  id: string;
}

/** The token standard's burn account: a transfer to it burns the item. */
export const BURN_ACCOUNT: Account = { owner: null, provider: null, id: 'cip-112/burn' };

/** A command and its disclosed contracts. */
type Prepared = [command: unknown, disclosedContracts: unknown[]];

export interface PrefetchedFactory {
  factoryId: string;
  choiceContext: {
    choiceContextData: { values: Record<string, unknown> };
    disclosedContracts: { templateId: string; contractId: string; createdEventBlob: string; synchronizerId: string }[];
  };
}

export interface Submitted {
  updateId: string;
  /** The interface the command was exercised on. */
  interfaceId: string;
  choice: string;
  /** Template ids of the disclosed contracts. */
  disclosed: string[];
  /** For a transfer, the `meta` keys the SDK set. */
  transferMetaKeys?: string[];
}

/** What `registryAuth: 'none'` does inside the SDK. */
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

/** Text of an SDKError, the registry's parsed error body or the Ledger API's error. */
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
  private readonly sdk: () => ReturnType<typeof DaWalletSdkHolder.createSdk>;
  private readonly service: TokenStandardService;
  private adminPromise: Promise<string> | undefined;

  private constructor(party: string, registryUrl: URL, sdk: DaWalletSdkHolder['sdk'], service: TokenStandardService) {
    this.party = party;
    this.registryUrl = registryUrl;
    this.sdk = sdk;
    this.service = service;
  }

  private static async createSdk(options: HolderOptions, token: string) {
    const auth = { method: 'static' as const, token };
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
    const { token } = options;
    const currentToken = typeof token === 'string' ? async () => token : token;
    // The SDK takes a fixed token, so a new token needs a new SDK.
    let sdkToken = await currentToken();
    let created = await DaWalletSdkHolder.createSdk(options, sdkToken);
    const sdk = async () => {
      const next = await currentToken();
      if (next !== sdkToken) {
        created = await DaWalletSdkHolder.createSdk(options, next);
        sdkToken = next;
      }
      return created;
    };
    // The lower-level service that the SDK's token namespace wraps.
    const ledgerProvider = new LedgerProvider({
      baseUrl: options.ledgerApiUrl,
      accessTokenProvider: {
        getAccessToken: currentToken,
        getAuthContext: async () => ({ accessToken: await currentToken(), userId: '' }),
      },
    });
    const service = new TokenStandardService(ledgerProvider, NO_REGISTRY_AUTH, false);
    return new DaWalletSdkHolder(options.party, new URL(options.registryUrl), sdk, service);
  }

  /**
   * The registry's instrument admin. The SDK's pending and holding queries are party-wide, so an instrument is matched
   * by admin and id, never by id alone: another registry may use the same id.
   */
  private instrumentAdmin(): Promise<string> {
    // A failed lookup is not kept, so the next call asks the registry again.
    this.adminPromise ??= this.service.getInstrumentAdmin(this.registryUrl).catch((error: unknown) => {
      this.adminPromise = undefined;
      throw error;
    });
    return this.adminPromise;
  }

  /** The pending V2 transfer instructions (mint offers and transfers) of one instrument. */
  async pendingOf(instrumentId: string): Promise<{ contractId: string; view: unknown }[]> {
    const pending = await (await this.sdk()).token.v2.transfer.pending(this.party);
    const admin = await this.instrumentAdmin();
    return pending
      .filter((contract) => {
        const instrument = contract.interfaceViewValue.transfer.instrumentId;
        return instrument.admin === admin && instrument.id === instrumentId;
      })
      .map((contract) => ({ contractId: contract.contractId, view: contract.interfaceViewValue }));
  }

  /** The pending V1 transfer instructions of one instrument. */
  async pendingV1Of(instrumentId: string): Promise<string[]> {
    const pending = await (await this.sdk()).token.v1.transfer.pending(this.party);
    const admin = await this.instrumentAdmin();
    return pending
      .filter((contract) => {
        const instrument = contract.interfaceViewValue.transfer.instrumentId;
        return instrument.admin === admin && instrument.id === instrumentId;
      })
      .map((contract) => contract.contractId);
  }

  /** This party's holdings of one instrument, from one query, so lock states belong to one snapshot. */
  async holdingsOf(
    instrumentId: string,
    includeLocked = false
  ): Promise<{ contractId: string; locked: boolean; meta: Record<string, string> }[]> {
    const all = await (await this.sdk()).token.v2.utxos.list({ partyId: this.party, includeLocked: true });
    const admin = await this.instrumentAdmin();
    const now = new Date();
    return all
      .filter(
        (h) =>
          h.interfaceViewValue.instrumentId.admin === admin && h.interfaceViewValue.instrumentId.id === instrumentId
      )
      .filter((h) => h.interfaceViewValue.account.owner === this.party)
      .map((h) => ({
        contractId: h.contractId,
        locked: TokenStandardService.isHoldingLocked(h, now),
        meta: { ...h.interfaceViewValue.meta.values },
      }))
      .filter((h) => includeLocked || !h.locked);
  }

  async accept(instructionCid: string): Promise<Submitted> {
    return this.submit(
      await (await this.sdk()).token.v2.transfer.accept(instructionCid, [this.party], this.registryUrl)
    );
  }

  /** Accepts through CIP-0056 V1. */
  async acceptV1(instructionCid: string): Promise<Submitted> {
    return this.submit(
      await (
        await this.sdk()
      ).token.v1.transfer.accept({ transferInstructionCid: instructionCid, registryUrl: this.registryUrl })
    );
  }

  /**
   * Prepares a V2 transfer with the SDK's high-level create, which only finds items the registry lists in
   * `listInstruments`.
   */
  async prepareTransfer(instrumentId: string, receiver: string): Promise<Prepared> {
    return (await this.sdk()).token.v2.transfer.create({
      sender: this.party,
      recipient: receiver,
      amount: '1',
      instrumentId,
      registryUrl: this.registryUrl,
    });
  }

  /**
   * Prepares a V2 transfer with the SDK's lower-level `createTransfer`, which also reaches unlisted items. With
   * `prefetched`, the SDK uses that factory and context and does not call the registry's transfer factory. The receiver
   * is a party's own account, or `BURN_ACCOUNT` to burn the item.
   */
  async prepareTransferDirect(
    instrumentId: string,
    receiver: string | Account,
    prefetched?: PrefetchedFactory,
    amount = '1'
  ): Promise<Prepared> {
    const admin = await this.instrumentAdmin();
    const account = (owner: string) => ({ owner, provider: null, id: '' });
    return this.service.v2.transfer.createTransfer(
      {
        sender: account(this.party),
        receiver: typeof receiver === 'string' ? account(receiver) : receiver,
        amount,
        instrumentAdmin: admin,
        instrumentId,
        actors: [this.party],
      },
      this.registryUrl,
      prefetched as Parameters<TokenStandardService['v2']['transfer']['createTransfer']>[2]
    ) as Promise<Prepared>;
  }

  /**
   * Prepares a V2 allocation that sends items to `receiver` in one settlement without a deadline, with the SDK's
   * `createAllocation`. `executor` may settle it.
   */
  async prepareAllocation(
    instrumentIds: string[],
    inputUtxos: string[],
    receiver: string,
    executor: string,
    settlementId: string
  ): Promise<Prepared> {
    const admin = await this.instrumentAdmin();
    const meta = { values: {} };
    return this.service.v2.allocation.createAllocation(
      {
        admin,
        inputUtxos,
        settlement: { executors: [executor], id: settlementId, cid: null, meta },
        spec: {
          admin,
          authorizer: { owner: this.party, provider: null, id: '' },
          transferLegSides: instrumentIds.map((instrumentId) => ({
            transferLegId: instrumentId,
            side: 'SenderSide',
            otherside: { owner: receiver, provider: null, id: '' },
            amount: '1',
            instrumentId,
            meta,
          })),
          settlementDeadline: null,
          nextIterationFunding: null,
          committed: false,
          meta,
        },
      },
      this.registryUrl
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

  /** Submits a prepared command as this party only (no `readAs`). */
  async submit(prepared: Prepared): Promise<Submitted> {
    const [command, disclosedContracts] = prepared;
    const wrapped = (command as { ExerciseCommand?: unknown }).ExerciseCommand ? command : { ExerciseCommand: command };
    const result = await (
      await this.sdk()
    ).ledger.internal.submit({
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

  /** What a prepared command would exercise, without submitting it. */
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
