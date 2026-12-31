import { assertEquals } from "jsr:@std/assert@1";
import { askRenderer } from "../renderers.ts";

const URL_ = "https://viewers.benchmarks.law/r/folio";
/** A renderer that is stopped `stops` times, then answers. */
const stopped = (stops: number, status = 200, reason = "Worker exceeded memory limit.") => {
  let asked = 0;
  return { fetch: () => ++asked <= stops ? Promise.reject(new Error(reason)) : Promise.resolve(new Response("page", { status })), asked: () => asked };
};

Deno.test("a render whose Worker was stopped is asked for once more", async () => {
  const r = stopped(1);
  assertEquals([(await askRenderer(r, URL_)).status, r.asked()], [200, 2]);
});

Deno.test("two binding failures give neutral guidance and are not cached", async () => {
  const r = stopped(2, 200, "Service binding unavailable");
  const res = await askRenderer(r, URL_);
  assertEquals([res.status, res.headers.get("cache-control"), r.asked()], [503, "no-store", 2]);
  assertEquals(await res.text(), "The server renderer is unavailable. Try again, or open the browser render instead.");
});

Deno.test("the renderer's own refusal is passed on, once", async () => {
  const r = stopped(0, 422);
  assertEquals([(await askRenderer(r, URL_)).status, r.asked()], [422, 1]);
});
