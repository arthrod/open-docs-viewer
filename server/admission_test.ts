import { assertEquals, assertRejects } from "jsr:@std/assert@1";
import { Busy, room } from "./queue.ts";
import { renderApp } from "./render-routes.ts";
import { currentResults, forgetResults } from "./results.ts";

const SRC = encodeURIComponent("https://example.com/a.docx");
const DOC = "0123456789abcdef";
/** `fetch` answers name lookups as public and hands out `document`; `during` watches each download. */
async function withDocument(run: () => Promise<void>, during: () => Promise<void> = () => Promise.resolve()) {
  const real = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    if (!String(input).startsWith("https://example.com/")) return Response.json({ Status: 0, Answer: [{ type: 1, data: "93.184.216.34" }] });
    await during();
    return new Response(new Uint8Array([0x50, 0x4b, 3, 4, 0, 0, 0, 0]));
  }) as typeof fetch;
  try {
    await run();
  } finally {
    globalThis.fetch = real;
  }
}

Deno.test("room: what is given back goes to whoever waits, once, and a full queue is refused", async () => {
  const take = room(1, 1);
  const first = await take();
  const second = take();
  await assertRejects(() => take(), Busy);
  first();
  first(); // giving it back twice makes no second room
  const leave = await second;
  let third = false;
  const waits = take().then((l) => ((third = true), l));
  await new Promise((r) => setTimeout(r, 5));
  assertEquals(third, false);
  leave();
  (await waits)();
});

Deno.test("documents are not downloaded all at once: two are held, whatever is asked", async () => {
  let now = 0, most = 0;
  const app = renderApp({ folio: async () => ({ html: "<html><body></body></html>", initMs: 0, renderMs: 0 }) });
  await withDocument(async () => {
    const all = await Promise.all(Array.from({ length: 6 }, () => app.request(`/r/folio?src=${SRC}`)));
    assertEquals(all.map((r) => r.status), [200, 200, 200, 200, 200, 200]);
  }, async () => {
    most = Math.max(most, ++now);
    await new Promise((r) => setTimeout(r, 10));
    now--;
  });
  assertEquals(most, 2);
});

Deno.test("a page image that needs the document laid out counts as a render; one that does not is free", async () => {
  const counted: string[] = [];
  const env = { RENDER_RATE_LIMITER: { limit: ({ key }: { key: string }) => (counted.push(key), Promise.resolve({ success: counted.length < 2 })) } };
  const app = renderApp({}, {
    opendoc: () => Promise.resolve(async (q, getBytes) => {
      if (q.n === "1") return new Response("kept");
      const got = await getBytes();
      return got instanceof Response ? got : new Response("laid out");
    }),
  });
  const ask = (n: number) => app.request(`/r/opendoc/page?src=${SRC}&doc=${DOC}&n=${n}&s=1`, { headers: { "x-visitor": "198.51.100.7" } }, env);
  await withDocument(async () => {
    assertEquals([await (await ask(1)).text(), counted.length], ["kept", 0]);
    assertEquals([await (await ask(2)).text(), counted], ["laid out", ["198.51.100.7"]]);
    assertEquals((await ask(3)).status, 429);
  });
});

Deno.test("a malformed page image address is refused before its engine is loaded", async () => {
  let loaded = 0;
  const app = renderApp({}, { opendoc: () => (loaded++, Promise.reject(new Error("engine"))) });
  assertEquals((await app.request(`/r/opendoc/page?src=${SRC}&doc=nope&n=1&s=1`)).status, 400);
  assertEquals((await app.request(`/r/opendoc/page?src=${SRC}&doc=${DOC}&n=0&s=1`)).status, 400);
  assertEquals(loaded, 0);
});

Deno.test("results: a refresh is handed over to be kept alive, and only when there is one", async () => {
  const real = globalThis.fetch;
  globalThis.fetch = (() => Promise.resolve(new Response("", { status: 500 }))) as typeof fetch;
  try {
    forgetResults();
    const kept: Promise<unknown>[] = [];
    await currentResults((p) => kept.push(p));
    assertEquals(kept.length, 1);
    await kept[0];
    await currentResults((p) => kept.push(p));
    assertEquals(kept.length, 1);
  } finally {
    globalThis.fetch = real;
    forgetResults();
  }
});

Deno.test("timed-out renders keep their document slots until the engine settles", async () => {
  const rendered = { html: "<body></body>", initMs: 0, renderMs: 0 };
  const html = Promise.withResolvers<typeof rendered>();
  const image = Promise.withResolvers<Response>();
  let downloads = 0;
  const app = renderApp({
    folio: () => html.promise,
    docxodus: () => Promise.resolve(rendered),
  }, {
    opendoc: () => Promise.resolve(async (_q, getBytes, turn) => {
      const got = await getBytes();
      return got instanceof Response ? got : turn(() => image.promise);
    }),
  }, { turnMs: 20, roomWaitMs: 20 });
  const quick = () => app.request(`/r/docxodus?src=${SRC}`);
  await withDocument(async () => {
    try {
      const timedOut = await app.request(`/r/folio?src=${SRC}`);
      assertEquals(timedOut.status, 503);
      assertEquals((await quick()).status, 200); // one hung render leaves one slot free
      const page = await app.request(`/r/opendoc/page?src=${SRC}&doc=${DOC}&n=1&s=1`);
      assertEquals(page.status, 503);
      assertEquals(downloads, 3);
      const full = await quick();
      assertEquals([full.status, full.headers.get("retry-after"), downloads], [503, "10", 3]);

      image.reject(new Error("layout failed after the response"));
      assertEquals((await quick()).status, 200); // a late rejection also returns the slot
      assertEquals(downloads, 4);
    } finally {
      html.resolve(rendered);
      image.resolve(new Response());
    }
  }, () => (downloads++, Promise.resolve()));
});
