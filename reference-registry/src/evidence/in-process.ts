// SPDX-License-Identifier: Apache-2.0

import type { Registry } from '../registry.ts';
import { handle } from '../server.ts';
import type { RegistryTransport } from './registry-client.ts';

/**
 * The registry's off-ledger API answered in this process, through the same routing as the HTTP server, with no
 * listening socket. For a run where no registry server is deployed: the registry still reads the ledger as its admin
 * party, and the wallets still use only what its API returns.
 */
export function inProcessRegistry(registry: Registry): RegistryTransport {
  return async ({ method, path, body }) => handle(registry, { method, url: path, body });
}
