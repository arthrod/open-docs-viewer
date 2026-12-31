/**
 * The server renders (`/r/<engine>`) as one Deno program: what the tests run, and a way to run them all locally
 * (`deno run -A render-server.ts`). In production each engine is a Worker of its own (scripts/build-renderers.ts).
 *
 *   GET /r/<engine>?src=<url>   docxodus, folio, eigenpal, plate, docen, wordcraft, superdoc,
 *                               opendoc, betteroffice, office-open, fidus-writer, docs-plus
 *   GET /r/<engine>/page?src=<url>&doc=<id>&n=<page>&s=<density>
 *                               one page of a server render that sends page images:
 *                               a PNG (wordcraft, opendoc) or an SVG (betteroffice)
 */
import { lazy, type PageRenderer, renderApp, type Renderer } from "./server/render-routes.ts";

/** The engines with a server route. server/navbar.ts lists the same slugs for its links; a test compares the two. */
export const RENDERERS: Record<string, Renderer> = {
  docxodus: lazy(async () => (await import("./server/docxodus.ts")).docxodusHtml),
  folio: lazy(async () => (await import("./server/folio.ts")).folioHtml),
  wordcraft: lazy(async () => (await import("./server/wordcraft.ts")).wordcraftHtml),
  // PNG pages from CasualOffice's Viewer SDK, one request per page, like WordCraft's.
  opendoc: lazy(async () => (await import("./server/opendoc.ts")).opendocHtml),
  // SVG pages: BetterOffice's layout and painter, on a canvas of ours that writes SVG (see the file).
  betteroffice: lazy(async () => (await import("./server/betteroffice.ts")).betterofficeHtml),
  docen: lazy(async () => (await import("./server/docen.ts")).docenHtml),
  // Unpaginated, like their pages on editors.benchmarks.law: each library's own reading of the file (see the files).
  "office-open": lazy(async () => (await import("./server/office-open.ts")).officeOpenHtml),
  "fidus-writer": lazy(async () => (await import("./server/fidus-writer.ts")).fidusHtml),
  "docs-plus": lazy(async () => (await import("./server/docs-plus.ts")).docsPlusHtml),
  // Unpaginated: SuperDoc's headless runtime and its HTML projection (see the file).
  superdoc: lazy(async () => (await import("./server/superdoc.ts")).superdocHtml),
  // docx-editor.dev (its open-docs slug is "eigenpal").
  eigenpal: lazy(async () => (await import("./server/docx-editor.ts")).docxEditorHtml),
  // Styled with the open-docs Plate page's own CSS (its shell head).
  plate: lazy(async () => (await import("./server/plate-page.ts")).platePageHtml),
};

/** The engines whose server route has a page-image route beside it. A test checks each is in RENDERERS too. */
export const PAGE_RENDERERS: Record<string, () => Promise<PageRenderer>> = {
  wordcraft: async () => (await import("./server/wordcraft.ts")).wordcraftPage,
  opendoc: async () => (await import("./server/opendoc.ts")).opendocPage,
  betteroffice: async () => (await import("./server/betteroffice.ts")).betterofficePage,
};

const app = renderApp(RENDERERS, PAGE_RENDERERS);
app.get("/healthz", (c) => c.text("ok"));

if (import.meta.main) Deno.serve({ port: 8080 }, app.fetch);
