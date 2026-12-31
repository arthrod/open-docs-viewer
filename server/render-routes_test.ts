import { assertEquals } from "jsr:@std/assert@1";
import { renderApp } from "./render-routes.ts";

Deno.test("a full render queue refuses a new request before downloading its document", async () => {
  const originalFetch = globalThis.fetch;
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let downloads = 0;
  globalThis.fetch = (input) => {
    const url = new URL(String(input));
    if (url.hostname === "cloudflare-dns.com") {
      return Promise.resolve(Response.json({ Answer: [{ type: 1, data: "1.1.1.1" }] }));
    }
    downloads++;
    return Promise.resolve(new Response(new Uint8Array([0x50, 0x4b])));
  };

  const app = renderApp({
    fake: async () => {
      started.resolve();
      await release.promise;
      return { html: "<p>Document</p>", initMs: 0, renderMs: 0 };
    },
  });
  const requests = Array.from({ length: 7 }, () =>
    app.request("/r/fake?src=https://docs.example.com/sample.docx")
  );
  try {
    await started.promise;
    const refused = await app.request("/r/fake?src=https://docs.example.com/sample.docx");
    assertEquals([refused.status, refused.headers.get("retry-after"), downloads], [503, "10", 1]);
  } finally {
    release.resolve();
    await Promise.allSettled(requests);
    globalThis.fetch = originalFetch;
  }
  assertEquals((await Promise.all(requests)).map((res) => res.status), Array(7).fill(200));
});
