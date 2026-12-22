import type { FetchBytes, FetchedResponse } from './assetImport';

// The webview's `fetch` as the network for `importRemoteImages`. This is
// provider-neutral (GIPHY will reuse it), so it lives apart from any client.
//
// Requests carry no credentials of any kind: no Authorization header, no
// cookies, no referrer. Provider API tokens must never reach an image CDN.
// Originals are fetched here, in the webview, and never from Rust: the Are.na
// CDN's WAF challenges non-browser clients.

export type BrowserFetch = (input: string, init: RequestInit) => Promise<Response>;

/** Reads `body` to the end, or cancels it and resolves null as soon as more than `maxBytes` arrive. */
export async function readCappedBody(body: ReadableStream<Uint8Array> | null, maxBytes: number): Promise<Uint8Array | null> {
  if (body === null) return new Uint8Array(0);
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      // Stop the download rather than buffer the rest of an oversized file.
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  if (chunks.length === 1) return chunks[0];
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

export function toFetchedResponse(response: Response, requestUrl: string): FetchedResponse {
  return {
    status: response.status,
    // `url` is the post-redirect address for real network responses; it is
    // only empty for synthetic Responses, which have no redirect to report.
    url: response.url || requestUrl,
    header: (name) => response.headers.get(name),
    readBody: (maxBytes) => readCappedBody(response.body, maxBytes),
  };
}

export function createBrowserFetchBytes(fetchImpl?: BrowserFetch): FetchBytes {
  // Resolved per call (and bound) so the browser doesn't throw "Illegal invocation".
  const doFetch: BrowserFetch = fetchImpl ?? ((input, init) => globalThis.fetch(input, init));
  return async (url, { signal }) => {
    const response = await doFetch(url, {
      method: 'GET',
      mode: 'cors',
      cache: 'no-store',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      redirect: 'follow',
      signal,
    });
    return toFetchedResponse(response, url);
  };
}

export const browserFetchBytes: FetchBytes = createBrowserFetchBytes();
