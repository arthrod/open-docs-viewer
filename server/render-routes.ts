/**
 * The routes of a server render, for whichever engines it is given: all twelve in the Deno program
 * (render-server.ts, the tests), one in each renderer's Worker (scripts/build-renderers.ts).
 */
import { Hono } from "npm:hono@4";
import { ENGINES } from "./engines.ts";
import { serverToggle } from "./navbar.ts";
import { type PageFacts, pageHeaders, pageQueryProblem } from "./page-headers.ts";
import { publicUrl } from "./net.ts";
import { DEFAULT_SRC, fetchDocx } from "./fetch-docx.ts";
import { renderFailure } from "./failure.ts";
import { Busy, room, TookTooLong, turns } from "./queue.ts";
import { tooLarge } from "./docx-size.ts";

/**
 * Server-rendered views: this server fetches and renders the document; the
 * browser gets finished HTML, like Word's and Google's viewers. Each renderer
 * reports its own init (one-time, per isolate) and render time.
 */
export type Rendered = PageFacts & { html: string; initMs: number; renderMs: number };
const FROZEN_CLOCK = globalThis.navigator?.userAgent === "Cloudflare-Workers";
/** `src` is where the document came from: WordCraft's page puts it in its image URLs. */
export type Renderer = (bytes: Uint8Array, src: URL) => Promise<Rendered>;

/**
 * Each renderer's module is imported on its first request, and that import
 * (downloading and compiling the engine) is counted in `init`: a cold
 * isolate pays it, a warm one does not, the same split Word's and Google's
 * servers hide from us.
 */
export function lazy(load: () => Promise<Renderer>): Renderer {
  let mod: Promise<Renderer> | undefined;
  return async (bytes, src) => {
    const t0 = performance.now();
    mod ??= load().catch((e) => {
      mod = undefined;
      throw e;
    });
    const render = await mod;
    const importMs = Math.round(performance.now() - t0);
    const r = await render(bytes, src);
    return { ...r, initMs: r.initMs + importMs };
  };
}

export type PageQuery = { doc?: string; n?: string; s?: string };
export type PageRenderer = (q: PageQuery, getBytes: () => Promise<Uint8Array | Response>, turn: <T>(job: () => Promise<T>) => Promise<T>) => Promise<Response>;

export function renderApp(renderers: Record<string, Renderer>, pageRenderers: Record<string, () => Promise<PageRenderer>> = {}, { turnMs, roomWaitMs }: { turnMs?: number; roomWaitMs?: number } = {}) {
const app = new Hono<{ Bindings: { RENDER_RATE_LIMITER?: { limit(o: { key: string }): Promise<{ success: boolean }> } } }>();

// Two documents held at once: the one being rendered, and the next one arriving.
const documentRoom = room(2, 6, roomWaitMs);
// One render at a time in this isolate, and at most six waiting (server/queue.ts).
const renderTurn = turns(6, turnMs);
/** The request can end before its engine does. Keep its document slot until that work settles. */
const releaseAfterTimeout = (err: unknown, leave: (() => void) | undefined) => {
  if (!leave || !(err instanceof TookTooLong) || !err.running) return leave;
  void err.running.then(leave, leave);
  return undefined;
};;
/** The answer to a render that got no turn, or held one too long: 503, to be tried again; never cached. */
const busyAnswer = (err: unknown): Response | null =>
  err instanceof Busy
    ? new Response("this server is rendering other documents: try again in a moment", { status: 503, headers: { "retry-after": "10", "cache-control": "no-store", "content-type": "text/plain; charset=utf-8" } })
    : err instanceof TookTooLong
    ? new Response(`${err.message}: try again, or open it in the browser render`, { status: 503, headers: { "retry-after": "30", "cache-control": "no-store", "content-type": "text/plain; charset=utf-8" } })
    : null;

app.get("/r/:engine", async (c) => {
  const engine = c.req.param("engine");
  // An own key only: "constructor" and the like are on every object and are not engines.
  const render = Object.hasOwn(renderers, engine) ? renderers[engine] : undefined;
  if (!render) return c.text("no server renderer for that engine", 404);
  const src = publicUrl(c.req.query("src") ?? DEFAULT_SRC);
  if (!src) return c.text("src must be a public https URL", 400);
  let rendered: Rendered;
  let queueMs = 0, fetchMs = 0;
  let leave: (() => void) | undefined;
  try {
    const asked = performance.now();
    leave = await documentRoom();
    const t0 = performance.now();
    const got = await fetchDocx(src);
    if (got instanceof Response) return got;
    fetchMs = Math.round(performance.now() - t0);
    // Refused before the engine sees it: a render that ends the isolate takes other requests with it.
    const refused = tooLarge(engine, got);
    if (refused) return c.text(refused, 422, { "cache-control": "no-store" });
    const turn = await renderTurn(() => render(got, src));
    rendered = turn.value;
    queueMs = turn.waitedMs + Math.round(t0 - asked);
  } catch (err) {
    leave = releaseAfterTimeout(err, leave);
    const busy = busyAnswer(err);
    if (busy) return busy;
    // A zip that is not a .docx, or a document the engine cannot read.
    console.error(`/r/${engine}`, JSON.stringify(src.href), err);
    return renderFailure(ENGINES.find((x) => x.slug === engine)?.name ?? engine, err);
  } finally {
    leave?.();
  }
  const { html, initMs, renderMs, pages, unpainted, scriptSrc, paginatedIn } = rendered;
  // queue: the wait for this isolate to finish the renders asked before this one.
  // In a Worker the clock stands still while code runs, so init and render would read 0: left out there.
  const timing = `fetch;dur=${fetchMs}, queue;dur=${queueMs}` + (FROZEN_CLOCK ? "" : `, init;dur=${initMs}, render;dur=${renderMs}`);
  const headers = { ...pageHeaders({ pages, unpainted, scriptSrc, paginatedIn }), "server-timing": timing, "cache-control": "no-store" };
  return new Response(serverToggle(html, engine, src), { headers });
});

/**
 * One page image of a server render that sends its pages as images (WordCraft, OpenDoc, BetterOffice).
 * Its page (/r/<engine>) holds one of these URLs per page and the browser asks
 * for each as it comes near the viewport. The document is fetched again only
 * by an isolate that does not hold its layout.
 */
app.get("/r/:engine/page", async (c) => {
  const engine = c.req.param("engine");
  if (!Object.hasOwn(pageRenderers, engine)) return c.text("no page images for that engine", 404);
  const src = publicUrl(c.req.query("src"));
  if (!src) return c.text("src must be a public https URL", 400);
  const q = { doc: c.req.query("doc"), n: c.req.query("n"), s: c.req.query("s") };
  const wrong = pageQueryProblem(q); // before the engine is loaded for it
  if (wrong) return c.text(wrong, 400, { "cache-control": "no-store" });
  let leave: (() => void) | undefined;
  try {
    const page = await pageRenderers[engine]();
    // Called only when this isolate has to lay the document out: that is a render, and counts as one. The same refusal
    // as the page itself, too: a page image's address must not be a way round the size guard.
    const guarded = async () => {
      const limiter = c.env?.RENDER_RATE_LIMITER;
      if (limiter && !(await limiter.limit({ key: c.req.header("x-visitor") ?? "unknown" })).success) {
        return new Response("too many renders from your address: try again in a minute", { status: 429, headers: { "retry-after": "60", "cache-control": "no-store" } });
      }
      leave = await documentRoom();
      const got = await fetchDocx(src);
      if (got instanceof Response) return got;
      const refused = tooLarge(engine, got);
      return refused ? new Response(refused, { status: 422, headers: { "cache-control": "no-store" } }) : got;
    };
    return await page(q, guarded, (job) => renderTurn(job).then((t) => t.value));
  } catch (err) {
    leave = releaseAfterTimeout(err, leave);
    const busy = busyAnswer(err);
    if (busy) return busy;
    console.error(`/r/${engine}/page`, JSON.stringify(src.href), err);
    return renderFailure(ENGINES.find((x) => x.slug === engine)?.name ?? engine, err);
  } finally {
    leave?.();
  }
});

// Anything a route did not answer for itself: logged whole, answered in one line.
app.onError((err, c) => {
  console.error(c.req.method, JSON.stringify(c.req.path), err);
  return new Response("this page could not be made; the error is in the server's log", { status: 500, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });
});

return app;
}
