/**
 * open-docs viewer — every .docx renderer from the open-docs bench as a
 * VIEW-ONLY page that takes the same input: one public document URL.
 *
 *   GET /                       the engines, the measured results, a URL form
 *   GET /v/<engine>?src=<url>   view-only page for one engine
 *   GET /api/doc?src=<url>      this server fetches the document (the way
 *                               Microsoft's and Google's servers fetch theirs)
 *   GET /r/<engine>?src=<url>   server-rendered, in that engine's own Worker (server/render-routes.ts)
 *                               (the sample documents: made in advance and kept in R2, server/in-advance.ts;
 *                               `&live=1` renders them now)
 *   GET /p/<build>/...          one page image of a render made in advance
 *   GET /results.json           the measurements shown on /
 *
 * Apples to apples: Microsoft's and Google's viewers fetch a public URL on
 * their servers and render it; here every open-source engine (and Apryse and
 * Nutrient) gets the same URL, this Worker fetches it, and the browser
 * renders it in the engine's own read-only mode. Every engine sits in the
 * same minimal page, and scripts/measure.py measures them all the same way.
 *
 * The engines' code is NOT copied: each page's markup comes from the open-docs
 * Worker (a service binding), and the browser loads each adapter straight from
 * editors.benchmarks.law (served with CORS). /client/* is static (scripts/build.ts).
 */
import { Container } from "@cloudflare/containers";
import { type Context, Hono } from "hono";
import { askRenderer, type Renderer } from "./renderers.ts";
import { absolutize } from "./server/absolutize.ts";
import { ENGINES, OPEN_DOCS } from "./server/engines.ts";
import { DEFAULT_SRC, fetchDocx } from "./server/fetch-docx.ts";
import { landingPage } from "./server/landing.ts";
import { PREPARED, preparedFor, preparedImage, preparedPage } from "./server/in-advance.ts";
import { goTarget } from "./server/navbar.ts";
import { publicUrl } from "./server/net.ts";
import { passedThrough, passThroughHeaders, passThroughUrl, VENDOR_ROOT } from "./server/pass-through.ts";
import { viewPage } from "./server/render.ts";
import { currentResults } from "./server/results.ts";

/**
 * Not used any more: the renders moved to Workers of their own (scripts/build-renderers.ts). Kept, with
 * its entries in wrangler.jsonc, so that going back is one deploy; it costs nothing while it sleeps.
 */
export class Renderers extends Container {
  override defaultPort = 8080;
  override sleepAfter = "5m";
}

/** The Worker each engine's server render runs in. */
const renderers = (env: Env): Record<string, Renderer> => ({
  docxodus: env.RENDER_DOCXODUS,
  folio: env.RENDER_FOLIO,
  wordcraft: env.RENDER_WORDCRAFT,
  opendoc: env.RENDER_OPENDOC,
  betteroffice: env.RENDER_BETTEROFFICE,
  docen: env.RENDER_DOCEN,
  "office-open": env.RENDER_OFFICE_OPEN,
  "fidus-writer": env.RENDER_FIDUS_WRITER,
  "docs-plus": env.RENDER_DOCS_PLUS,
  superdoc: env.RENDER_SUPERDOC,
  eigenpal: env.RENDER_EIGENPAL,
  plate: env.RENDER_PLATE,
});

const app = new Hono<{ Bindings: Env }>();

/**
 * From this data centre's cache, or made by `make` and kept there. `key` holds the build's hash, so what is
 * kept never goes stale. A cache that fails is a slower answer, not an error.
 */
async function kept(c: Context<{ Bindings: Env }>, key: string, make: () => Promise<Response | null>): Promise<Response | null> {
  const address = new URL(key, "https://viewers.benchmarks.law").href;
  const hit = await caches.default.match(address).catch(() => undefined);
  if (hit) return hit;
  const res = await make();
  if (!res) return null;
  // Read from the bucket again for the cache, not split off this answer: the longest page is 106 MB, and a
  // reader slower than the cache would leave it all waiting in this Worker's 128 MB.
  c.executionCtx.waitUntil((async () => {
    const copy = await make();
    if (!copy) return;
    const headers = new Headers(copy.headers);
    headers.set("cache-control", "public, max-age=31536000, immutable");
    await caches.default.put(address, new Response(copy.body, { headers }));
  })().catch((e) => console.error("cache.put", JSON.stringify(key), e)));
  return res;
}

app.get("/api/doc", async (c) => {
  const src = publicUrl(c.req.query("src"));
  if (!src) return c.text("src must be a public https URL", 400);
  const got = await fetchDocx(src);
  if (got instanceof Response) return got;
  return new Response(got as Uint8Array<ArrayBuffer>, {
    headers: {
      "content-type": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      // Measured cold: never served from a cache here.
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  });
});

app.get("/v/:slug", async (c) => {
  const e = ENGINES.find((x) => x.slug === c.req.param("slug"));
  if (!e) return c.text("unknown engine", 404);
  const src = publicUrl(c.req.query("src") ?? DEFAULT_SRC);
  if (!src) return c.text("src must be a public https URL", 400);
  const shell = await c.env.OPEN_DOCS.fetch(`${OPEN_DOCS}/api/shells/${e.slug}`);
  if (!shell.ok) throw new Error(`open-docs answered ${shell.status} for ${e.slug}'s page`);
  return c.html(viewPage(e, await shell.json(), src, absolutize));
});

app.get("/r/*", async (c) => {
  const all = renderers(c.env), slug = c.req.path.split("/")[2];
  // An own key only: "constructor" and the like are on every object and are not engines.
  const renderer = Object.hasOwn(all, slug) ? all[slug] : undefined;
  if (!renderer) return c.text("no server renderer for that engine", 404);
  const src = publicUrl(c.req.query("src") ?? DEFAULT_SRC);
  if (!src) return c.text("src must be a public https URL", 400);
  const ready = preparedFor(new URL(c.req.url));
  if (ready) {
    const page = await kept(c, `/prepared/${PREPARED.build}/${ready.sample}/${ready.engine}`, () => preparedPage(c.env.RENDERS, ready)).catch((e) => {
      console.error("prepared page", JSON.stringify(c.req.path), e);
      return null; // rendered live instead
    });
    if (page) {
      // The address outlives this set of renders: a browser asks again each time, and is told "unchanged".
      const headers = new Headers(page.headers);
      headers.set("cache-control", "no-cache");
      const known = c.req.header("if-none-match")?.replace(/^W\//, "");
      if (known && known === headers.get("etag")?.replace(/^W\//, "")) {
        await page.body?.cancel();
        return new Response(null, { status: 304, headers });
      }
      return new Response(page.body, { headers });
    }
  }
  // The page images of a render already made are not counted.
  if (!c.req.path.endsWith("/page")) {
    const { success } = await c.env.RENDER_RATE_LIMITER.limit({ key: c.req.header("cf-connecting-ip") ?? "unknown" });
    if (!success) return c.text("too many renders from your address: try again in a minute", 429, { "retry-after": "60", "cache-control": "no-store" });
  }
  return askRenderer(renderer, c.req.url);
});

app.get("/p/*", async (c) => {
  const path = new URL(c.req.url).pathname;
  return (await kept(c, path, () => preparedImage(c.env.RENDERS, path))) ?? c.text("not found", 404, { "cache-control": "no-store" });
});

app.get("/results.json", async (c) => c.json(await currentResults()));

app.get("/", async (c) => c.html(landingPage(ENGINES, await currentResults(), DEFAULT_SRC)));

/** The landing's form without its script (`action="/go"`): to the engine's page, or back to the landing. */
app.get("/go", (c) => c.redirect(goTarget(c.req.query("engine"), c.req.query("src"), ENGINES) ?? "/", 303));

/**
 * Safety net: an engine that asks THIS origin for an open-docs path at run
 * time (site-relative fetches) gets it from open-docs. The measurement script
 * counts these requests separately; none are expected.
 */
// Engines whose shell says `sameOrigin` (a Worker or a frame of their own files: react-docx,
// OpenDoc, BetterOffice, OnlyOffice) get those files from this origin, under VENDOR_ROOT.
app.get(`${VENDOR_ROOT}/*`, async (c) => {
  const target = passThroughUrl(OPEN_DOCS, new URL(c.req.url));
  if (!target) return c.text("not found", 404);
  return passedThrough(await c.env.OPEN_DOCS.fetch(target, { headers: passThroughHeaders() }));
});

const PROXIED = /^\/(api\/blank\.docx|api\/sample\.docx|api\/svg-raw\/|vendor\/|lib\/|editors\/)/;
app.get("*", async (c) => {
  const url = new URL(c.req.url);
  if (!PROXIED.test(url.pathname)) return c.text("not found", 404);
  const res = await c.env.OPEN_DOCS.fetch(OPEN_DOCS + url.pathname + url.search, { headers: passThroughHeaders() });
  return passedThrough(res);
});

// Anything a route did not answer for itself: logged whole, answered in one line.
app.onError((err, c) => {
  console.error(c.req.method, JSON.stringify(c.req.path), err);
  return new Response("this page could not be made; the error is in the server's log", { status: 500, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });
});

export default app;
