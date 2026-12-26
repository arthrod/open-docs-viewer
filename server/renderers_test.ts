import { assertEquals } from "jsr:@std/assert@1";
import { askRenderer } from "../renderers.ts";

const URL_ = "https://viewers.benchmarks.law/r/folio";
/** A renderer that is stopped `stops` times, then answers. */
const stopped = (stops: number, status = 200) => {
  let asked = 0;
  return { fetch: () => ++asked <= stops ? Promise.reject(new Error("Worker exceeded memory limit.")) : Promise.resolve(new Response("page", { status })), asked: () => asked };
};

Deno.test("a render whose Worker was stopped is asked for once more", async () => {
  const r = stopped(1);
  assertEquals([(await askRenderer(r, URL_)).status, r.asked()], [200, 2]);
});

Deno.test("a document that stops the Worker twice is answered in words, and not cached", async () => {
  const r = stopped(9);
  const res = await askRenderer(r, URL_);
  assertEquals([res.status, res.headers.get("cache-control"), r.asked()], [503, "no-store", 2]);
  assertEquals((await res.text()).includes("ran out of memory"), true);
});

Deno.test("the renderer's own refusal is passed on, once", async () => {
  const r = stopped(0, 422);
  assertEquals([(await askRenderer(r, URL_)).status, r.asked()], [422, 1]);
});
