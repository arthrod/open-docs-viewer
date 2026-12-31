import { assertEquals } from "jsr:@std/assert@1";
import { askAgain } from "../container-retry.ts";

const answers = (...list: Array<[string, number]>) => {
  let asked = 0;
  return { ask: () => Promise.resolve(new Response(...((([t, status]) => [t, { status }])(list[Math.min(asked++, list.length - 1)]) as [string, ResponseInit]))), asked: () => asked };
};
const LOST: [string, number] = ["Container suddenly disconnected, try again", 500];

Deno.test("a render whose container was lost is asked for again", async () => {
  const a = answers(LOST, ["There is no Container instance available at this time.", 503], ["page", 200]);
  const res = await askAgain(a.ask, [0, 0]);
  assertEquals([res.status, await res.text(), a.asked()], [200, "page", 3]);
});

Deno.test("the page's own error is passed on, once", async () => {
  const a = answers(["this page could not be made", 500]);
  const res = await askAgain(a.ask, [0, 0]);
  assertEquals([res.status, await res.text(), a.asked()], [500, "this page could not be made", 1]);
});

Deno.test("a container that stays lost gives a 503 that says to reload", async () => {
  const a = answers(LOST);
  const res = await askAgain(a.ask, [0, 0]);
  assertEquals([res.status, res.headers.get("retry-after"), a.asked()], [503, "5", 3]);
});
