/**
 * dist-renderers/<engine>/: one Worker per server render (`node scripts/build-renderers.ts [engine…]`).
 *
 * A Worker has 128 MB, so each engine gets its own. The sources in server/ are written for Deno; this bundles
 * them as they are, and changes only what the Workers runtime does not allow: compiling WebAssembly while
 * running (each .wasm is shipped as a module, compiled at deploy) and importing a module by its address.
 * Every pinned patch target must be loaded and each replacement must match its expected count.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { basename, dirname, join } from "node:path";
import { gunzipSync } from "node:zlib";
import { build, type Loader, type Plugin } from "esbuild";

const ROOT = join(import.meta.dirname, "..");
process.chdir(ROOT);
const OUT = "dist-renderers";

/** Each engine's render function, and the page-image function of those that send page images. */
const ENGINES: Record<string, { render: [string, string]; page?: string; prelude?: string }> = {
  "office-open": { render: ["office-open.ts", "officeOpenHtml"] },
  "fidus-writer": { render: ["fidus-writer.ts", "fidusHtml"] },
  "docs-plus": { render: ["docs-plus.ts", "docsPlusHtml"] },
  plate: { render: ["plate-page.ts", "platePageHtml"] },
  superdoc: { render: ["superdoc.ts", "superdocHtml"] },
  docen: { render: ["docen.ts", "docenHtml"] },
  folio: { render: ["folio.ts", "folioHtml"] },
  eigenpal: { render: ["docx-editor.ts", "docxEditorHtml"] },
  wordcraft: {
    render: ["wordcraft.ts", "wordcraftHtml"],
    page: "wordcraftPage",
    prelude: `import wasm from "wordcraft.wasm"; bundled.wordcraft = wasm;`,
  },
  opendoc: {
    render: ["opendoc.ts", "opendocHtml"],
    page: "opendocPage",
    prelude: `import wasm from "@casualoffice/opendoc-viewer/pkg/opendoc_viewer_bg.wasm"; bundled.opendoc = wasm;`,
  },
  betteroffice: {
    render: ["betteroffice.ts", "betterofficeHtml"],
    page: "betterofficePage",
    prelude: `import wasm from "@betteroffice/docx/dist/generated/edit/docx_edit_bg.wasm";
import * as yrs from "./node_modules/@betteroffice/docx/dist/yrs/index.mjs";
import * as editor from "./node_modules/@betteroffice/docx/dist/editor/index.mjs";
import * as layout from "./node_modules/@betteroffice/docx/dist/layout/index.mjs";
import * as render from "./node_modules/@betteroffice/docx/dist/layout/render/index.mjs";
import * as wasmEdit from "./node_modules/@betteroffice/docx/dist/wasm-edit.mjs";
import * as fonts from "./node_modules/@betteroffice/fonts/dist/index.js";
bundled.betteroffice = { yrs, editor, layout, render, fonts, wasmEdit, wasm };`,
  },
  docxodus: {
    render: ["docxodus.ts", "docxodusHtml"],
    prelude: `import * as docxodus from "docxodus/core"; bundled.docxodus = docxodus;`,
  },
};

const replaceExpected = (code: string, from: string | RegExp, to: string, what: string, expected: number) => {
  const n = typeof from === "string"
    ? code.split(from).length - 1
    : [...code.matchAll(new RegExp(from.source, from.global ? from.flags : from.flags + "g"))].length;
  if (n !== expected) throw new Error(`${what}: ${n} matches for ${from}, expected ${expected}`);
  return code.replace(from, () => to);
};

const once = (code: string, from: string | RegExp, to: string, what: string) =>
  replaceExpected(code, from, to, what, 1);

const HARFBUZZ = "dist-PKZR6RSH.js";
const DOTNET_NODE_CHECKS = new Map([
  ["dotnet.js", 2],
  ["dotnet.native.js", 1],
  ["dotnet.runtime.js", 2],
]);

const pkgRoot = (file: string) => {
  for (let d = dirname(file); d !== "/"; d = dirname(d)) {
    if (existsSync(join(d, "package.json")) && JSON.parse(readFileSync(join(d, "package.json"), "utf8")).name) return d;
  }
  throw new Error(`no package.json above ${file}`);
};
/** A package file's address on jsDelivr: what import.meta.url is in a bundle, so that fonts beside a module are found. */
const cdnUrl = (file: string) => {
  const root = pkgRoot(file);
  const { name, version } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  return `https://cdn.jsdelivr.net/npm/${name}@${version}${file.slice(root.length)}`;
};

/** WordCraft's module, downloaded once and checked against the hash server/wordcraft.ts pins. */
async function wordcraftWasm() {
  const src = readFileSync("server/wordcraft.ts", "utf8");
  const pinned = (name: string) => src.match(new RegExp(`${name}\\s*=\\s*"([0-9a-f]+)"`))![1];
  const file = `node_modules/.cache/wordcraft-${pinned("WASM_GZ_SHA256").slice(0, 16)}.wasm`;
  if (!existsSync(file)) {
    const res = await fetch(`https://raw.githubusercontent.com/arthrod/open-docs/${pinned("COMMIT")}/tools/wordcraft-render/dist/wc_render_bg.wasm.gz`);
    if (!res.ok) throw new Error(`WordCraft wasm: HTTP ${res.status}`);
    const gz = Buffer.from(await res.arrayBuffer());
    if (createHash("sha256").update(gz).digest("hex") !== pinned("WASM_GZ_SHA256")) throw new Error("WordCraft wasm: its SHA-256 is not the pinned one");
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, gunzipSync(gz));
  }
  return join(ROOT, file);
}

/** HarfBuzz calls JavaScript through small WebAssembly adapters, one per signature, that it compiles as it runs: made here instead. */
function trampoline(sig: string) {
  const t: Record<string, number> = { i: 0x7f, p: 0x7f, j: 0x7e, f: 0x7d, d: 0x7c };
  const params = [...sig.slice(1)].map((c) => t[c]), result = sig[0] === "v" ? [] : [t[sig[0]]];
  const type = [1, 0x60, params.length, ...params, result.length, ...result];
  return Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0, 1, type.length, ...type, 2, 7, 1, 1, 101, 1, 102, 0, 0, 7, 5, 1, 1, 102, 0, 0);
}

function workers(engine: string, dir: string): Plugin {
  const emitted = new Set<string>();
  const targets = new Map<string, number>(
    (engine === "eigenpal" ? [HARFBUZZ] : engine === "docxodus" ? ["core.js", ...DOTNET_NODE_CHECKS.keys()] : [])
      .map((file) => [file, 0]),
  );
  const loadedTarget = (file: string) => {
    const count = targets.get(file);
    if (count !== undefined) targets.set(file, count + 1);
  };
  /** Put a file beside the bundle, and name it as the bundle imports it. */
  const emit = (name: string, bytes: Uint8Array) => {
    if (!emitted.has(name)) writeFileSync(join(dir, name), bytes);
    emitted.add(name);
    return `./${name}`;
  };
  const emitWasm = (file: string) => emit(basename(file), readFileSync(file));
  return {
    name: "workers",
    setup(b) {
      // npm:name@version/sub → the installed package, whose version must be the one asked for.
      b.onResolve({ filter: /^npm:/ }, async (a) => {
        const [, name, version, sub = ""] = a.path.match(/^npm:((?:@[^/]+\/)?[^@/]+)@([^/]+)(\/.*)?$/)!;
        const aliased = `${name}-${version}`;
        const local = existsSync(join("node_modules", aliased)) ? aliased : name;
        const got = JSON.parse(readFileSync(join("node_modules", local, "package.json"), "utf8")).version;
        if (got !== version && got.split(".")[0] !== version) throw new Error(`${name}: ${got} is installed, ${version} is asked for`);
        return b.resolve(local + sub, { kind: a.kind, resolveDir: ROOT });
      });
      b.onResolve({ filter: /^https:\/\/esm\.sh\// }, (a) => b.resolve(`npm:${new URL(a.path).pathname.slice(1)}`, { kind: a.kind, resolveDir: ROOT }));
      // open-docs' own files, pinned by commit.
      b.onResolve({ filter: /^https:\/\/raw\.githubusercontent\.com\// }, (a) => ({ path: a.path, namespace: "web" }));
      b.onResolve({ filter: /.*/, namespace: "web" }, (a) =>
        a.path.startsWith(".") ? { path: new URL(a.path, a.importer).href, namespace: "web" } : b.resolve(a.path, { kind: a.kind, resolveDir: ROOT }));
      b.onLoad({ filter: /.*/, namespace: "web" }, async (a) => {
        const res = await fetch(a.path);
        if (!res.ok) throw new Error(`${a.path}: HTTP ${res.status}`);
        return { contents: await res.text(), loader: "ts" };
      });
      // Node's own modules: the runtime has them (nodejs_compat); a require() of one becomes an import.
      b.onResolve({ filter: new RegExp(`^(node:.+|${builtinModules.filter((m) => !m.startsWith("_")).join("|")})$`) }, (a) => {
        const path = a.path.startsWith("node:") ? a.path : `node:${a.path}`;
        return a.kind === "require-call" ? { path, namespace: "node-require" } : { path, external: true };
      });
      b.onLoad({ filter: /.*/, namespace: "node-require" }, (a) => ({ contents: `import * as m from "${a.path}"; module.exports = m.default ?? m;`, resolveDir: ROOT }));
      b.onResolve({ filter: /.*/, namespace: "node-require" }, (a) => ({ path: a.path, external: true }));

      // Plate's mammoth is esm.sh's build, which is the package's browser one: it reads an ArrayBuffer, not a path.
      if (engine === "plate") {
        b.onResolve({ filter: /^\.\/(unzip|docx\/files|files)$/ }, (a) => {
          const m = a.importer.match(/^(.*\/mammoth)\/lib\/(.*)$/);
          const file = m && join("browser", dirname(m[2]), `${a.path}.js`);
          return m && existsSync(join(m[1], file!)) ? { path: join(m[1], file!) } : undefined;
        });
      }

      b.onResolve({ filter: /\.wasm$/ }, async (a) => {
        if (a.path.startsWith("./") && emitted.has(a.path.slice(2))) return { path: a.path, external: true };
        const file = a.path === "wordcraft.wasm" ? await wordcraftWasm() : a.path.startsWith(".") ? join(a.resolveDir, a.path) : join(ROOT, "node_modules", a.path);
        return { path: emitWasm(file), external: true };
      });
      b.onResolve({ filter: /^\.\/.+\.bin$/ }, (a) => ({ path: a.path, external: true }));

      b.onLoad({ filter: /node_modules\/.*\.(mjs|js)$/ }, (a) => {
        let code = readFileSync(a.path, "utf8");
        const before = code;
        const head: string[] = [];
        // "The .wasm beside this file": wasm-bindgen's loaders take the compiled module in its place.
        code = code.replace(/new URL\(\s*["'](\.{0,2}\/?[^"']+\.wasm)["']\s*,\s*import\.meta\.url\s*\)(?!\.href)/g, (_, rel) => {
          const id = `__wasm${head.length}`;
          head.push(`import ${id} from "${emitWasm(join(dirname(a.path), rel))}";`);
          return id;
        });
        if (a.path.endsWith(`/@docx-editor.dev/core/dist/${HARFBUZZ}`)) {
          loadedTarget(HARFBUZZ);
          const sigs = [...new Set([...code.matchAll(/addFunction\([\s\S]*?,"([vipjfd]+)"\)/g)].map((m) => m[1]))];
          sigs.forEach((s, i) => head.push(`import __sig${i} from "${emit(`hb-${s}.wasm`, trampoline(s))}";`));
          head.push(`import __hb from "${emitWasm(join(dirname(a.path), "harfbuzz.wasm"))}";`);
          head.push(`const __sigs = {${sigs.map((s, i) => `${s}: __sig${i}`).join(", ")}};`);
          code = once(code, `o=typeof process=="object"&&process.versions?.node&&process.type!="renderer"`, "o=false", "HarfBuzz's Node check");
          code = once(code, "A=new WebAssembly.Module(y)", "A=__sigs[h]", "HarfBuzz adapters");
          code = once(code, "var A=await r_(B,q,y)", "var A={instance:new WebAssembly.Instance(__hb,y)}", "HarfBuzz module");
        }
        if (/\/docxodus\/dist\//.test(a.path)) {
          loadedTarget(basename(a.path));
          code = docxodus(a.path, code, head, emit);
        }
        if (code.includes("import.meta.url")) code = code.replaceAll("import.meta.url", JSON.stringify(cdnUrl(a.path)));
        if (code === before && !head.length) return undefined;
        return { contents: head.join("\n") + "\n" + code, loader: "js" as Loader, resolveDir: dirname(a.path) };
      });
      b.onEnd((result) => {
        if (result.errors.length) return;
        const errors = [...targets].flatMap(([file, count]) =>
          count === 1 ? [] : [{ text: `${engine}: patch target ${file} was loaded ${count} times, expected 1` }]
        );
        return { errors };
      });
    },
  };
}

/** Docxodus is a .NET program: its runtime's three scripts are bundled, and its assemblies shipped as data. */
function docxodus(path: string, code: string, head: string[], emit: (name: string, bytes: Uint8Array) => string) {
  const file = basename(path), fw = join(pkgRoot(path), "dist/wasm/_framework");
  if (file === "core.js") {
    head.push(`import { dotnet as __dotnet } from "./wasm/_framework/dotnet.js";`);
    code = once(code, "const { dotnet } = await import(/* webpackIgnore: true */ /* @vite-ignore */ dotnetPath);", "const dotnet = __dotnet;", "Docxodus's runtime import");
    // Its own message says only that the files are missing; the cause is worth logging.
    code = once(code, /    catch \{\n        return false;\n    \}\n\}\nasync function loadWasm/, `    catch (e) {\n        console.error("docxodus runtime", e);\n        return false;\n    }\n}\nasync function loadWasm`, "Docxodus's catch");
  }
  if (file === "dotnet.js") {
    head.push(`import * as __native from "./dotnet.native.js"; import * as __runtime from "./dotnet.runtime.js"; import { config as __boot } from "./dotnet.boot.js";`);
    head.push(`import __dotnetWasm from "${emit("dotnet.native.wasm", readFileSync(join(fw, "dotnet.native.wasm")))}";`);
    const assemblies = readdirSync(fw).filter((f) => f.endsWith(".wasm") && f !== "dotnet.native.wasm");
    assemblies.forEach((f, i) => head.push(`import __a${i} from "${emit(f.replace(/\.wasm$/, ".bin"), readFileSync(join(fw, f)))}";`));
    head.push(`const __assemblies = {${assemblies.map((f, i) => `${JSON.stringify(f)}: __a${i}`).join(", ")}};`);
    code = once(code, `n=Ie?await Promise.resolve(new WebAssembly.Module(e)):await WebAssembly.compile(e)`, "n=__dotnetWasm", "the .NET module");
    code = once(code, `(await import(ce(o,"manifest"))).config`, "structuredClone(__boot)", ".NET's configuration");
    code = once(code, "nt=import(/*! webpackIgnore: true */e.resolvedUrl)", "nt=Promise.resolve(__runtime)", ".NET's runtime script");
    code = once(code, "rt=import(/*! webpackIgnore: true */t.resolvedUrl)", "rt=Promise.resolve(__native)", ".NET's native script");
    // Every file it would download: an assembly's bytes, or nothing for the module above.
    code = once(code, /if\(Pe\.loadBootResource\)\{const o=ge\(e\);/, `const __f=e.name;if(__assemblies[__f]||__f==="dotnet.native.wasm")return Promise.resolve(new Response(__assemblies[__f]??new Uint8Array()));if(Pe.loadBootResource){const o=ge(e);`, ".NET's downloads");
  }
  // nodejs_compat makes the runtime look like Node, whose files and modules .NET would then read.
  const expected = DOTNET_NODE_CHECKS.get(file);
  if (expected !== undefined) {
    code = replaceExpected(code, /(["']object["']==typeof process|typeof process == ["']object["'])/g, "false", `${file}'s Node checks`, expected);
  }
  return code;
}

const asked = process.argv.slice(2);
if (!asked.length) rmSync(OUT, { recursive: true, force: true });
await Promise.all(Object.entries(ENGINES).filter(([slug]) => !asked.length || asked.includes(slug)).map(async ([slug, e]) => {
  const dir = join(OUT, slug);
  mkdirSync(dir, { recursive: true });
  const [file, fn] = e.render;
  // The engine is loaded by the first request (lazy), not at the Worker's start, which may take one second at most.
  const entry = `import { lazy, renderApp } from "./server/render-routes.ts";
const engine = () => import("engine");
const app = renderApp({ ${JSON.stringify(slug)}: lazy(async () => (await engine()).render) }, ${e.page ? `{ ${JSON.stringify(slug)}: async () => (await engine()).page }` : "{}"});
export default { fetch: (request, env) => app.fetch(request, env) };`;
  const engine = `import { bundled } from "./server/bundled.ts";
bundled.layouts = 1;
${e.prelude ?? ""}
export { ${fn} as render${e.page ? `, ${e.page} as page` : ""} } from "./server/${file}";`;
  const result = await build({
    stdin: { contents: entry, resolveDir: ROOT, sourcefile: `renderer-${slug}.ts`, loader: "ts" },
    outfile: join(dir, "index.js"),
    bundle: true, format: "esm", platform: "neutral", target: "es2022",
    mainFields: ["module", "main"], conditions: ["workerd", "worker", "import", "default"],
    define: { "process.env.NODE_ENV": '"production"' },
    minify: true, keepNames: true, sourcemap: "linked", legalComments: "linked", logLevel: "warning", metafile: true,
    plugins: [
      { name: "engine", setup(b) {
        b.onResolve({ filter: /^engine$/ }, () => ({ path: "engine", namespace: "engine" }));
        b.onLoad({ filter: /.*/, namespace: "engine" }, () => ({ contents: engine, resolveDir: ROOT, loader: "ts" }));
      } },
      workers(slug, dir),
    ],
  });
  writeFileSync(join(dir, "wrangler.json"), JSON.stringify({
    name: `open-docs-viewer-${slug}`,
    main: "index.js",
    no_bundle: true,
    find_additional_modules: true,
    rules: [{ type: "CompiledWasm", globs: ["*.wasm"] }, { type: "Data", globs: ["*.bin"] }],
    compatibility_date: "2026-12-24",
    // A visitor names the document's address: it is fetched as anyone on the internet would, never past a site's front door.
    compatibility_flags: ["nodejs_compat", "global_fetch_strictly_public"],
    limits: { cpu_ms: 60000 },
    // Rate-limit new page layouts against the same namespace as the viewer.
    ...(e.page ? { ratelimits: [{ name: "RENDER_RATE_LIMITER", namespace_id: "4201", simple: { limit: 30, period: 60 } }] } : {}),
    // Reached only through the viewer's service bindings.
    workers_dev: process.env.RENDERERS_PUBLIC === "1",
    preview_urls: false,
    observability: { enabled: true, head_sampling_rate: 1 },
  }, null, 2));
  const kb = (n: number) => `${Math.round(n / 1024)} KB`;
  const others = readdirSync(dir).filter((f) => /\.(wasm|bin)$/.test(f)).reduce((n, f) => n + readFileSync(join(dir, f)).length, 0);
  console.log(slug.padEnd(14), "js", kb(Object.values(result.metafile.outputs).find((o) => o.entryPoint)?.bytes ?? 0), " wasm+data", kb(others));
}));
