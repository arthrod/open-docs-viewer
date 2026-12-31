import { engineLock } from "../scripts/engine-lock.ts";
import { assert, assertEquals } from "jsr:@std/assert@1";
import { createHash } from "node:crypto";
import { fetchDocx } from "./fetch-docx.ts";
import { type PreparedManifest, PREPARED, preparedFor, preparedImage, preparedPage } from "./in-advance.ts";
import { serverToggle } from "./navbar.ts";
import { SAMPLES, sampleUrl } from "./samples.ts";

const MANIFEST: PreparedManifest = {
  build: "0123456789ab", renderedAt: "2026-12-27", environment: "", lock: "",
  docs: { showcase: { sha256: "", failed: {}, engines: { folio: { initMs: 1, renderMs: 2, bytes: 3, pages: 3 }, docxodus: { initMs: 1, renderMs: 2, bytes: 3, scriptSrc: "'self'" } } } },
};
const at = (q: string) => preparedFor(new URL(`https://viewers.benchmarks.law/r/${q}`), MANIFEST);
const src = (u: string) => `src=${encodeURIComponent(u)}`;
const store = (...keys: string[]) => ({ get: (k: string) => Promise.resolve(keys.includes(k) ? { body: new Response(k).body!, httpEtag: '"e"' } : null) });

Deno.test("a sample opened at its plain address is answered in advance; anything else is rendered live", () => {
  assertEquals([at("folio")?.sample, at(`folio?${src(sampleUrl(SAMPLES[0]))}`)?.sample], ["showcase", "showcase"]);
  assertEquals(
    [
      "folio?live=1",
      `folio?${src(sampleUrl(SAMPLES[0]))}&live=1`,
      "folio?n=1f", // scripts/measure_server.py
      `folio?${src(sampleUrl(SAMPLES[0]) + "?n=1f")}`, // scripts/measure_server_client.py
      `folio?${src("https://example.com/showcase.docx")}`,
      `folio?${src(sampleUrl(SAMPLES[1]))}`, // a sample this set does not hold
      "superdoc", // an engine it does not hold
      "constructor",
      "folio/page",
    ].map(at),
    Array(9).fill(null),
  );
});

Deno.test("a prepared page carries the live page's security headers, and a missing one is left to the live route", async () => {
  const res = await preparedPage(store("0123456789ab/showcase/docxodus.html"), at("docxodus")!, MANIFEST);
  assert(res!.headers.get("content-security-policy")!.includes("script-src 'self'"));
  assertEquals([res!.headers.get("etag"), res!.headers.get("x-rendered")], ['"e"', "in advance, 2026-12-27"]);
  await res!.body!.cancel();
  assertEquals(await preparedPage(store(), at("folio")!, MANIFEST), null);
});

Deno.test("only page images can be asked for by address, and an SVG may run nothing", async () => {
  const svg = "0123456789ab/showcase/betteroffice/1@1.svg", all = store(svg, "0123456789ab/showcase/folio.html", "secret");
  const res = await preparedImage(all, `/p/${svg}`);
  assertEquals([res!.headers.get("content-type"), res!.headers.get("content-security-policy")!.includes("sandbox")], ["image/svg+xml", true]);
  await res!.body!.cancel();
  for (const p of ["/p/0123456789ab/showcase/folio.html", "/p/secret", "/p/../secret", `/p/${svg}/x`]) assertEquals(await preparedImage(all, p), null);
});

Deno.test("a page made in advance says so and links to a live render", () => {
  const out = serverToggle("<body></body>", "folio", new URL("https://example.com/a.docx?a=1&b=2"), "2026-12-27");
  assert(out.includes("rendered in advance"));
  assert(out.includes(`href="/r/folio?src=${encodeURIComponent("https://example.com/a.docx?a=1&b=2")}&amp;live=1"`));
  assertEquals(serverToggle("<body></body>", "folio", new URL("https://example.com/a.docx")).includes("live=1"), false);
});

Deno.test("the prepared set was made from today's samples and today's engine versions (else: pnpm run prerender)", async () => {
  const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
  assertEquals(PREPARED.lock, engineLock(), "an engine's package changed since");
  for (const s of SAMPLES) {
    const got = await fetchDocx(new URL(sampleUrl(s)));
    assertEquals(PREPARED.docs[s.id].sha256, sha(got as Uint8Array), `${s.file} changed since`);
  }
});
