/**
 * What the server renders are made with: a SHA-256 over the packages and remote files deno.lock holds, and their own
 * packages, but not this repository's tools. A new wrangler does not make the renders old; a new engine does.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

type Lock = { specifiers: Record<string, string>; npm: Record<string, { integrity: string; dependencies?: string[] }>; remote?: Record<string, string> };
/** Not part of any page. A package not listed here counts. */
const TOOLS = new Set(["@cloudflare/containers", "@types/node", "esbuild", "hono", "typescript", "wrangler"]);
function lockPart(key: string, pattern: RegExp): string {
  const part = pattern.exec(key)?.[1];
  if (!part) throw new Error(`deno.lock has an invalid package key: ${key}`);
  return part;
}
const nameOf = (key: string) => lockPart(key, /^(@?[^@]+)/);
/** `name@1.2.3_peer@4` → `name@1.2.3`: a peer is listed for itself. */
const plain = (key: string) => lockPart(key, /^(@?[^@]+@[^_]+)/);

export function engineLock(text = readFileSync("deno.lock", "utf8")): string {
  const lock: Lock = JSON.parse(text);
  const byName = new Map(Object.keys(lock.npm).map((k) => [nameOf(k), k]));
  const todo = Object.entries(lock.specifiers).filter(([s]) => s.startsWith("npm:")).map(([s, version]) => `${nameOf(s.slice(4))}@${version}`);
  const seen = new Set<string>();
  for (let key; (key = todo.pop());) {
    if (seen.has(key) || TOOLS.has(nameOf(key))) continue;
    if (!lock.npm[key]) throw new Error(`deno.lock has no ${key}`);
    seen.add(key);
    // A dependency is named alone when the lock holds one version of it.
    for (const d of lock.npm[key].dependencies ?? []) todo.push(lock.npm[d] ? d : byName.get(d) ?? d);
  }
  const lines = new Set([...[...seen].map((k) => `${plain(k)} ${lock.npm[k].integrity}`), ...Object.entries(lock.remote ?? {}).map((r) => r.join(" "))]);
  return createHash("sha256").update([...lines].sort((a, b) => (a < b ? -1 : 1)).join("\n")).digest("hex");
}
