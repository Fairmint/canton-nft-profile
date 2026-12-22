// SPDX-License-Identifier: Apache-2.0

import { loadConfig } from './config.ts';
import { JsonApiLedger, tokenFromFile } from './ledger.ts';
import { ALL_COLLECTIONS, Registry } from './registry.ts';
import { createRegistryServer, shutdown } from './server.ts';

const config = loadConfig(process.env);
const ledger = new JsonApiLedger({
  url: config.ledgerUrl,
  adminParty: config.adminParty,
  ...(config.token !== undefined && { token: config.token }),
  ...(config.tokenFile !== undefined && { token: tokenFromFile(config.tokenFile) }),
});
const registry = new Registry({
  ledger,
  adminParty: config.adminParty,
  listedCollections: config.listedCollections,
  withheldCollections: config.withheldCollections,
  ...(config.operators !== undefined && { operators: config.operators }),
  ...(config.packageName !== undefined && { packageName: config.packageName }),
  ...(config.moduleName !== undefined && { moduleName: config.moduleName }),
});
const server = createRegistryServer(registry, {
  ...(config.corsOrigin !== undefined && { corsOrigin: config.corsOrigin }),
});
server.listen(config.port, config.host, () => {
  console.log(`NFT reference registry on http://${config.host}:${config.port}/registry`);
  console.log(listingPolicy());
  checkAtStartup().catch((error: unknown) => {
    const reason = error instanceof Error ? error.message : String(error);
    console.warn(`WARNING: not ready; check the ledger URL, the token and the admin party. ${reason}`);
  });
});
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => void shutdown(server).then(() => process.exit(0)));
}

async function checkAtStartup(): Promise<void> {
  await registry.checkReady();
  const configured = [
    ...config.listedCollections.filter((id) => id !== ALL_COLLECTIONS),
    ...config.withheldCollections,
  ];
  const undeclared = await registry.undeclaredCollections(new Set(configured));
  if (undeclared.length > 0) {
    console.warn(
      `WARNING: the registry's rules declare no collection ${undeclared.map((id) => JSON.stringify(id)).join(', ')}; ` +
        'check LISTED_COLLECTIONS and WITHHELD_COLLECTIONS'
    );
  }
}

function listingPolicy(): string {
  const { listedCollections: listed, withheldCollections: withheld } = config;
  // Quoted, so that one id with a comma does not look like two ids.
  const names = (ids: string[]) => ids.map((id) => JSON.stringify(id)).join(', ') || 'none';
  const listing = listed.includes(ALL_COLLECTIONS) ? 'every collection' : names(listed);
  return `listed collections: ${listing}; withheld collections: ${names(withheld)}`;
}
