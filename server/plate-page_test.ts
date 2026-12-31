import { assertEquals, assertRejects } from "jsr:@std/assert@1";
import { DEFAULT_SRC } from "./fetch-docx.ts";
import { platePageHtml } from "./plate-page.ts";

Deno.test("Plate's page: a head that could not be fetched is asked for again, then kept", async () => {
  const real = globalThis.fetch;
  let asked = 0;
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    if (!String(input).endsWith("/api/shells/plate")) return real(input, init);
    return Promise.resolve(++asked === 1 ? new Response("", { status: 503 }) : Response.json({ head: "<style>.from-open-docs{}</style>" }));
  }) as typeof fetch;
  try {
    const docx = new Uint8Array(await (await real(DEFAULT_SRC)).arrayBuffer());
    await assertRejects(() => platePageHtml(docx), Error, "503");
    const both = await Promise.all([platePageHtml(docx), platePageHtml(docx)]);
    assertEquals([both.every((r) => r.html.includes(".from-open-docs")), asked], [true, 2]);
  } finally {
    globalThis.fetch = real;
  }
});
