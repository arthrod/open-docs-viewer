/** Fetching the visitor's document: shared by the Worker (/api/doc) and the renderers (/r/*). */
import { fetchFailure, publicUrl, resolvesPublic } from "./net.ts";

/** The open-docs rich sample, hosted on Hugging Face (arthrod/open-docs-fixtures). */
export const DEFAULT_SRC =
  "https://huggingface.co/datasets/arthrod/open-docs-fixtures/resolve/main/showcase.docx";

const MAX_BYTES = 25 * 1024 * 1024;

const FETCH_DEADLINE_MS = 20_000;
const MAX_REDIRECTS = 5;
// Never cached: the next request may find the document there.
export const fail = (status: number, msg: string) => new Response(msg, { status, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });

/**
 * Fetch a public .docx on this server (shared by /api/doc and /r/*).
 *
 * Every redirect hop is re-checked with publicUrl (https, no local or
 * literal-IP hosts) instead of letting fetch follow it; the body is read in
 * chunks and abandoned the moment it passes 25 MB, whatever the headers
 * claim; headers and body share one deadline.
 * A public name that resolves to a private address (127.0.0.1.nip.io) is
 * refused at every hop by asking a public resolver first (server/net.ts).
 * Not covered: a DNS server that answers that check and the connection
 * differently (rebinding). Neither a Worker nor a Container is on a private
 * network of ours, so there is nothing behind them to reach.
 */
export async function fetchDocx(first: URL): Promise<Uint8Array | Response> {
  const signal = AbortSignal.timeout(FETCH_DEADLINE_MS);
  let url = first;
  let res: Response | undefined;
  try {
    for (let hop = 0; ; hop++) {
      if (!(await resolvesPublic(url.hostname))) return fail(422, "the document URL points to an address that is not public, or its address could not be checked");
      res = await fetch(url, { redirect: "manual", signal, headers: { "user-agent": "open-docs-viewer (+https://viewers.benchmarks.law)" } });
      if (res.status < 300 || res.status >= 400) break;
      await res.body?.cancel();
      const next = res.headers.get("location") ? publicUrl(new URL(res.headers.get("location")!, url).href) : null;
      if (!next) return fail(422, "the document URL redirects to a non-public or non-https address");
      if (hop >= MAX_REDIRECTS) return fail(422, "too many redirects");
      url = next;
    }
    if (!res.ok) {
      await res.body?.cancel();
      return fail(422, `fetching the document failed: upstream ${res.status}`);
    }
    if (Number(res.headers.get("content-length") ?? 0) > MAX_BYTES) {
      await res.body?.cancel();
      return fail(413, "document larger than 25 MB");
    }
    const chunks: Uint8Array[] = [];
    let size = 0;
    const reader = res.body!.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > MAX_BYTES) {
        await reader.cancel();
        return fail(413, "document larger than 25 MB");
      }
      chunks.push(value);
    }
    const bytes = new Uint8Array(size);
    let at = 0;
    for (const ch of chunks) {
      bytes.set(ch, at);
      at += ch.length;
    }
    // A .docx is a zip: "PK".
    if (bytes[0] !== 0x50 || bytes[1] !== 0x4b) return fail(415, "that URL is not a .docx (no zip header)");
    return bytes;
  } catch (e) {
    if (signal.aborted) return fail(408, `the document did not arrive within ${FETCH_DEADLINE_MS / 1000}s`);
    // A host that does not exist, a refused connection, a broken TLS handshake: the document's
    // address is what failed. 
    // Said in a fixed phrase: the runtime's text names the stage and the address it reached.
    console.error("fetchDocx", JSON.stringify(url.hostname), JSON.stringify(`${(e as Error)?.message ?? e} | ${((e as Error)?.cause as Error)?.message ?? ""}`.slice(0, 400)));
    return fail(422, `the document could not be fetched: ${fetchFailure(e)}`);
  }
}
