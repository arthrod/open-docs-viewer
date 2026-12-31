/** Asking an engine's own Worker for a render. */
export type Renderer = { fetch(url: string, init?: RequestInit): Promise<Response> };

const STOPPED = "This engine's server render stopped twice on this document. A long document can need more memory than the server has. Open it in the browser render, or try again in a moment.";

/**
 * The renderer's answer. A Worker that passes 128 MB is stopped with the requests it was answering, which may be
 * another document's fault: asked once more, it answers from a fresh one. Why it stopped is in the log, not known here.
 * `visitor` is whose render it is, for the renderer's own count of the layouts its page images make it lay out.
 */
export async function askRenderer(renderer: Renderer, url: string, visitor = "unknown"): Promise<Response> {
  for (let left = 1; ; left--) {
    try {
      return await renderer.fetch(url, { headers: { "x-visitor": visitor } });
    } catch (err) {
      console.error("renderer stopped", JSON.stringify(new URL(url).pathname), err);
      if (left > 0) continue;
      return new Response(STOPPED, { status: 503, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });
    }
  }
}
