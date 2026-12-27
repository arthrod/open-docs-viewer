/**
 * Uploads the set scripts/prerender.ts made (results/prerendered.json names it): to R2, which the site serves
 * from, and to a public Hugging Face dataset, the archive. Deploy the Worker after this, not before.
 *
 *   node scripts/publish-prerendered.ts
 *
 * What is already there is skipped, so a stopped upload carries on. Earlier sets stay in both places: a page
 * already open still asks for its images. It writes through a remote binding, not `wrangler r2 object put`:
 * that is one API call per file, and an account has 1,200 of those per five minutes.
 */
import { execFileSync } from "node:child_process";
import { copyFileSync, globSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getPlatformProxy } from "wrangler";

process.chdir(join(import.meta.dirname, ".."));
const { build } = JSON.parse(readFileSync("results/prerendered.json", "utf8"));
const TYPE: Record<string, string> = { html: "text/html; charset=utf-8", png: "image/png", svg: "image/svg+xml" };
const files = globSync(`prerendered/${build}/**/*.{html,png,svg}`);
if (!files.length) throw new Error(`prerendered/${build} is empty: run scripts/prerender.ts first`);

const config = join(tmpdir(), `odv-publish-${process.pid}.json`);
writeFileSync(config, JSON.stringify({ name: "open-docs-viewer-publish", compatibility_date: "2026-12-24", r2_buckets: [{ binding: "RENDERS", bucket_name: "open-docs-viewer-renders", remote: true }] }));
const { env, dispose } = await getPlatformProxy<{ RENDERS: R2Bucket }>({ configPath: config, persist: false });
try {
  const sizes = async () => {
    const there = new Map<string, number>();
    for (let cursor: string | undefined; ;) {
      const page = await env.RENDERS.list({ prefix: `${build}/`, cursor });
      for (const o of page.objects) there.set(o.key, o.size);
      if (!page.truncated) return there;
      cursor = page.cursor;
    }
  };
  const missing = async () => {
    const there = await sizes();
    return files.filter((f) => there.get(f.slice("prerendered/".length)) !== statSync(f).size);
  };
  const todo = await missing();
  console.log(`${files.length} files, ${todo.length} to upload`);
  await Promise.all(Array.from({ length: 12 }, async () => {
    for (let f; (f = todo.pop());) {
      await env.RENDERS.put(f.slice("prerendered/".length), readFileSync(f), { httpMetadata: { contentType: TYPE[f.split(".").pop()!] } });
    }
  }));
  const left = await missing();
  if (left.length) throw new Error(`${left.length} files are not in R2, such as ${left[0]}: run this again`);
  console.log("R2 holds the whole set");
} finally {
  await dispose();
}
if (!process.argv.includes("--r2-only")) {
  copyFileSync("results/prerendered.json", `prerendered/${build}/manifest.json`);
  execFileSync("hf", ["upload", "arthrod/open-docs-renders", `prerendered/${build}`, build, "--repo-type", "dataset", "--commit-message", `Renders ${build}`], { stdio: "inherit" });
}
