/** dist/client/: the browser's files, TypeScript turned into JavaScript at the same address. */
import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { transformSync } from "esbuild";

process.chdir(join(import.meta.dirname, ".."));
rmSync("dist", { recursive: true, force: true });
mkdirSync("dist/client", { recursive: true });
for (const f of readdirSync("client")) {
  if (f.endsWith(".ts")) writeFileSync(`dist/client/${f}`, transformSync(readFileSync(`client/${f}`, "utf8"), { loader: "ts", target: "es2022" }).code);
  // Docxodus's paginator is loaded from jsDelivr (server/docxodus.ts).
  else if (f !== "dx-paginate.js") cpSync(`client/${f}`, `dist/client/${f}`);
}
// Cloudflare would label .ts files as video.
writeFileSync("dist/_headers", "/client/*.ts\n  Content-Type: text/javascript; charset=utf-8\n");
