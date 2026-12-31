/**
 * Docxodus (.NET → WebAssembly) on this server: its own DOCX → HTML converter,
 * in its Paginated mode, with headers, footers, footnotes and endnotes.
 *
 * Docxodus paginates by measuring laid-out text (its PaginationEngine, or the
 * export-browser package, which lays out in a frame). Deno has no layout
 * engine, so the split is: the server does the conversion (the .NET part,
 * the heavy one); the browser runs Docxodus's own paginateHtml once, from
 * this site's origin (client/dx-boot.js, client/dx-paginate.js: built by scripts/build-dx-paginate.sh), to flow it into page boxes.
 */
import { bundled } from "./bundled.ts";

// deno-lint-ignore no-explicit-any
let dx: Promise<any> | undefined;

export async function docxodusHtml(bytes: Uint8Array) {
  const t0 = performance.now();
  dx ??= (bundled.docxodus ? Promise.resolve(bundled.docxodus) : import("npm:docxodus@15.1.0/core")).then(async (m) => (await m.initialize(), m)).catch((e) => {
    dx = undefined; // a failed init is retried on the next request
    throw e;
  });
  const m = await dx;
  const t1 = performance.now();
  const converted: string = await m.convertDocxToHtml(bytes, {
    paginationMode: m.PaginationMode.Paginated,
    renderHeadersAndFooters: true,
    renderFootnotesAndEndnotes: true,
    // A redline is shown as one: insertions and deletions, not the accepted text.
    renderTrackedChanges: true,
  });
  // Shipped as JSON data (never executed); "<" escaped so nothing in it can close the element.
  const data = JSON.stringify(converted).replace(/</g, "\\u003c");
  const srvCss = `
:root{--bg:#fafaf8;--surface:#fff;--ink:#0a0a0a}
html,body.odv-srv{margin:0;min-height:100%;background:var(--bg);font-family:"Libre Franklin",system-ui,sans-serif}
body.odv-srv{padding:24px 0}
#viewer{display:flex;flex-direction:column;align-items:center}
`;
  const html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" /><title>Docxodus · server-converted, paginated here</title>
<style>${srvCss}</style>
<script type="application/json" id="dx-html">${data}</script>
<link rel="modulepreload" href="/client/dx-paginate.js" />
<script type="module" src="/client/dx-boot.js"></script>
</head><body class="odv-srv"><div id="viewer"></div></body></html>`;
  return { html, initMs: Math.round(t1 - t0), renderMs: Math.round(performance.now() - t1), scriptSrc: "'self'", paginatedIn: "browser" as const };
}
