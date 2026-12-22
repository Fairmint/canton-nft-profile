// SPDX-License-Identifier: Apache-2.0

/** How the evidence runner reaches the registry's off-ledger API: a reply of a status and a JSON body. */
export type RegistryTransport = (request: {
  method: 'GET' | 'POST';
  /** The path and query, starting with `/registry/`, percent-encoded. */
  path: string;
  body?: unknown;
}) => Promise<{ status: number; body: unknown }>;

/** The registry's off-ledger API at a base URL (the URL a wallet is given), over HTTP. */
export function httpRegistry(baseUrl: string, fetchFn: typeof fetch = fetch, timeoutMs = 30_000): RegistryTransport {
  const base = baseUrl.replace(/\/+$/, '');
  return async ({ method, path, body }) => {
    const response = await fetchFn(`${base}${path}`, {
      method,
      headers: { accept: 'application/json', ...(body !== undefined && { 'content-type': 'application/json' }) },
      ...(body !== undefined && { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await response.text();
    let parsed: unknown = text;
    try {
      parsed = text === '' ? undefined : JSON.parse(text);
    } catch {
      // Keep the text: an error page from a proxy is still worth reporting.
    }
    return { status: response.status, body: parsed };
  };
}
