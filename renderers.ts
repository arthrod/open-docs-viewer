/** Asking an engine's own Worker for a render. */
export type Renderer = { fetch(url: string, init?: RequestInit): Promise<Response> };

const UNAVAILABLE = "The server renderer is unavailable. Try again, or open the browser render instead.";

/**
 * The renderer's answer. A Worker that passes 128 MB is stopped with the requests it was answering, which may be
 * another document's fault. Retry once; a rejected binding request does not establish why the Worker failed.
 * `visitor` identifies the caller for rate limiting page-image layouts.
 */
export async function askRenderer(renderer: Renderer, url: string, visitor = "unknown"): Promise<Response> {
  for (let left = 1; ; left--) {
    try {
      return await renderer.fetch(url, { headers: { "x-visitor": visitor } });
    } catch (err) {
      console.error("renderer stopped", JSON.stringify(new URL(url).pathname), err);
      if (left > 0) continue;
      return new Response(UNAVAILABLE, { status: 503, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });
    }
  }
}
