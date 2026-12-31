/**
 * Renders the sample documents with every server engine, on this computer, into prerendered/<build>/ and
 * results/prerendered.json (server/in-advance.ts serves them; scripts/publish-prerendered.ts uploads them).
 *
 *   deno run -A scripts/prerender.ts                              everything
 *   deno run -A scripts/prerender.ts --one <engine> <sample>      one render (what the line above starts)
 *
 * The pages come from the same functions the live routes call, without the size limits a Worker's 128 MB sets.
 * Every render gets a process of its own and they are timed one after another, so none times another; the page
 * images are drawn afterwards, three engines at a time.
 */
import { createHash } from "node:crypto";
import { PAGE_RENDERERS, RENDERERS } from "../render-server.ts";
import { fetchDocx } from "../server/fetch-docx.ts";
import type { Prepared, PreparedManifest } from "../server/in-advance.ts";
import { serverToggle } from "../server/navbar.ts";
import { SAMPLES, sampleUrl } from "../server/samples.ts";
import { engineLock } from "./engine-lock.ts";

const OUT = "prerendered", WORK = `${OUT}/work`, RUNS = 3, LIMIT_MS = 180_000;
const sha256 = (b: Uint8Array | string) => createHash("sha256").update(b).digest("hex");
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
const [mode, engine, sample] = Deno.args;

if (mode === "--one") {
  const doc = SAMPLES.find((s) => s.id === sample);
  if (!doc) throw new Error(`Unknown sample: ${sample}`);
  const src = new URL(sampleUrl(doc));
  const bytes = await Deno.readFile(`${WORK}/${sample}.docx`);
  const first = await RENDERERS[engine](bytes, src);
  const times = [first.renderMs];
  while (times.length < RUNS) times.push((await RENDERERS[engine](bytes, src)).renderMs);
  const { html, pages, unpainted, scriptSrc, paginatedIn } = first;
  await Deno.writeTextFile(`${WORK}/${sample}.${engine}.html`, html);
  const facts: Prepared = { initMs: first.initMs, renderMs: median(times), bytes: 0, pages, unpainted, scriptSrc, paginatedIn };
  await Deno.writeTextFile(`${WORK}/${sample}.${engine}.json`, JSON.stringify(facts));
  Deno.exit(0);
}

if (mode === "--images") {
  // Every address the page asks for, answered by the live page-image route's own function.
  const bytes = await Deno.readFile(`${WORK}/${sample}.docx`);
  const html = await Deno.readTextFile(`${WORK}/${sample}.${engine}.html`);
  const draw = await PAGE_RENDERERS[engine]();
  await Deno.mkdir(`${WORK}/${sample}/${engine}`, { recursive: true });
  const densities = html.includes("&amp;s=1.5") ? ["1", "1.5"] : ["1"];
  for (const [, doc, n] of html.matchAll(/ src="\/r\/[a-z]+\/page\?src=[^"&]+&amp;doc=([0-9a-f]{16})&amp;n=(\d+)&amp;s=1"/g)) {
    for (const density of densities) {
      const res = await draw({ doc, n, s: density }, () => Promise.resolve(bytes), (job) => job());
      if (!res.ok) throw new Error(`page ${n}@${density}: ${res.status} ${await res.text()}`);
      const ext = res.headers.get("content-type") === "image/svg+xml" ? "svg" : "png";
      await Deno.writeFile(`${WORK}/${sample}/${engine}/${n}@${density}.${ext}`, new Uint8Array(await res.arrayBuffer()));
    }
  }
  Deno.exit(0);
}

/** This script again, as a process of its own. Null when it worked, else why not. */
async function run(...args: string[]): Promise<string | null> {
  const limitMs = LIMIT_MS * (args[0] === "--images" ? 4 : 1);
  const signal = AbortSignal.timeout(limitMs);
  const { success, stderr } = await new Deno.Command(Deno.execPath(), { args: ["run", "-A", "scripts/prerender.ts", ...args], stdout: "null", stderr: "piped", signal }).output();
  if (success) return null;
  if (signal.aborted) return `did not finish within ${limitMs / 1000} s`;
  const said = new TextDecoder().decode(stderr).split("\n").map((l) => l.trim());
  return (said.find((l) => /error|memory/i.test(l)) ?? said.find(Boolean) ?? "stopped").replace(/\x1b\[[0-9;]*m/g, "").slice(0, 200);
}

await Deno.remove(OUT, { recursive: true }).catch(() => {});
await Deno.mkdir(WORK, { recursive: true });
const docs: PreparedManifest["docs"] = {};
for (const s of SAMPLES) {
  const got = await fetchDocx(new URL(sampleUrl(s)));
  if (got instanceof Response) throw new Error(`${s.file}: ${await got.text()}`);
  await Deno.writeFile(`${WORK}/${s.id}.docx`, got);
  docs[s.id] = { sha256: sha256(got), engines: {}, failed: {} };
}
for (const s of SAMPLES) {
  for (const e of Object.keys(RENDERERS)) {
    const why = await run("--one", e, s.id);
    if (why) docs[s.id].failed[e] = why;
    else docs[s.id].engines[e] = JSON.parse(await Deno.readTextFile(`${WORK}/${s.id}.${e}.json`));
    console.log(s.id, e, why ?? `init ${docs[s.id].engines[e].initMs} ms, render ${docs[s.id].engines[e].renderMs} ms`);
  }
}
const jobs = SAMPLES.flatMap((s) => Object.keys(PAGE_RENDERERS).filter((e) => docs[s.id].engines[e]).map((e) => [e, s.id]));
await Promise.all([0, 1, 2].map(async () => {
  for (let job; (job = jobs.shift());) {
    const [e, s] = job, why = await run("--images", e, s);
    if (why) {
      delete docs[s].engines[e];
      docs[s].failed[e] = `page images: ${why}`;
    }
    console.log(s, e, "images", why ?? "drawn");
  }
}));

// The set is named by what is in it: every page as it is served (but for the name itself) and every image, in a fixed order.
const renderedAt = new Date().toISOString().slice(0, 10);
for (const sample of SAMPLES) {
  const { id } = sample, src = new URL(sampleUrl(sample));
  for (const e of Object.keys(docs[id].engines)) {
    const file = `${WORK}/${id}.${e}.html`;
    await Deno.writeTextFile(file, serverToggle(await Deno.readTextFile(file), e, src, renderedAt));
  }
}
const all = createHash("sha256").update(renderedAt);
for (const [id, d] of Object.entries(docs)) {
  for (const e of Object.keys(d.engines)) {
    all.update(await Deno.readFile(`${WORK}/${id}.${e}.html`));
    if (!PAGE_RENDERERS[e]) continue;
    const names = [...Deno.readDirSync(`${WORK}/${id}/${e}`)].map((f) => f.name).sort((a, b) => (a < b ? -1 : 1));
    for (const n of names) all.update(n).update(await Deno.readFile(`${WORK}/${id}/${e}/${n}`));
  }
}
const build = all.digest("hex").slice(0, 12);
for (const [id, d] of Object.entries(docs)) {
  await Deno.mkdir(`${OUT}/${build}/${id}`, { recursive: true });
  for (const e of Object.keys(d.engines)) {
    let html = await Deno.readTextFile(`${WORK}/${id}.${e}.html`);
    if (PAGE_RENDERERS[e]) {
      const ext = [...Deno.readDirSync(`${WORK}/${id}/${e}`)][0].name.split(".").pop();
      html = html.replace(/\/r\/[a-z]+\/page\?src=[^"&]+&amp;doc=[0-9a-f]{16}&amp;n=(\d+)&amp;s=([\d.]+)/g, (_, n, s) => `/p/${build}/${id}/${e}/${n}@${s}.${ext}`);
      if (html.includes("/page?")) throw new Error(`${id} ${e}: a page image's address was not rewritten`);
      await Deno.rename(`${WORK}/${id}/${e}`, `${OUT}/${build}/${id}/${e}`);
    }
    d.engines[e].bytes = new TextEncoder().encode(html).length;
    await Deno.writeTextFile(`${OUT}/${build}/${id}/${e}.html`, html);
  }
}
const manifest: PreparedManifest = {
  build,
  renderedAt,
  environment: Deno.env.get("PRERENDER_WHERE") ?? `Deno ${Deno.version.deno}, ${Deno.build.os} ${Deno.build.arch}`,
  lock: engineLock(),
  docs,
};
await Deno.writeTextFile("results/prerendered.json", JSON.stringify(manifest, null, 1) + "\n");
await Deno.remove(WORK, { recursive: true });
console.log(`${OUT}/${build}`);
