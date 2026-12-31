/**
 * The sample documents' server renders, made in advance (scripts/prerender.ts) by the same code as the live
 * ones and kept in R2: a reader gets the finished page instead of waiting for the engine to run again on a
 * document that does not change. Any other document, `?live=1` and every measurement (a never-seen `?n=`)
 * are rendered live.
 */
import MANIFEST_JSON from "../results/prerendered.json" with { type: "json" };
import { DEFAULT_SRC } from "./fetch-docx.ts";
import { type PageFacts, pageHeaders, SVG_CSP } from "./page-headers.ts";
import { SAMPLES, sampleUrl } from "./samples.ts";

/** One engine's render of one sample. */
export interface Prepared extends PageFacts {
  /** One-time start of the engine, and the median render after it. */
  initMs: number;
  renderMs: number;
  bytes: number;
}
export interface PreparedManifest {
  /** Names the set in R2 and in every address: a new set never mixes with an old one in a cache. */
  build: string;
  renderedAt: string;
  environment: string;
  /** Which engine versions made it (scripts/engine-lock.ts). */
  lock: string;
  docs: Record<string, { sha256: string; engines: Record<string, Prepared>; failed: Record<string, string> }>;
}
export const PREPARED = MANIFEST_JSON as PreparedManifest;

/** The part of an R2 bucket and of a cache this needs. */
export interface Store {
  get(key: string): Promise<{ body: ReadableStream; httpEtag: string } | null>;
}

/** The sample and the render this request can be given, or null when it is to be rendered live. */
export function preparedFor(url: URL, manifest = PREPARED): { sample: string; engine: string; facts: Prepared } | null {
  const engine = /^\/r\/([a-z-]+)$/.exec(url.pathname)?.[1];
  if (!engine) return null;
  // Only ever the plain address: `live=1` or a measurement's `n=` asks for a render made now.
  if ([...url.searchParams.keys()].some((k) => k !== "src")) return null;
  const src = url.searchParams.get("src") ?? DEFAULT_SRC;
  const sample = SAMPLES.find((s) => sampleUrl(s) === src)?.id;
  const engines = sample ? manifest.docs[sample]?.engines : undefined;
  return sample && engines && Object.hasOwn(engines, engine) ? { sample, engine, facts: engines[engine] } : null;
}

export const pageKey = (build: string, sample: string, engine: string) => `${build}/${sample}/${engine}.html`;

/** A page image's address is `/p/` and its key in the bucket. */
const IMAGE = /^\/p\/([0-9a-f]{12}\/[a-z0-9-]+\/[a-z-]+\/[1-9]\d{0,5}@(?:1|1\.5)\.(png|svg))$/;

/** A finished page, or null when the store does not hold it (then it is rendered live). */
export async function preparedPage(store: Store, found: NonNullable<ReturnType<typeof preparedFor>>, manifest = PREPARED): Promise<Response | null> {
  const got = await store.get(pageKey(manifest.build, found.sample, found.engine));
  if (!got) return null;
  return new Response(got.body, {
    headers: {
      ...pageHeaders(found.facts),
      etag: got.httpEtag,
      "x-rendered": `in advance, ${manifest.renderedAt}`,
      "x-render-ms": String(found.facts.renderMs),
    },
  });
}

/** One page image of a render made in advance, or null when there is none at that address. */
export async function preparedImage(store: Store, path: string): Promise<Response | null> {
  const m = IMAGE.exec(path);
  const got = m && await store.get(m[1]);
  if (!m || !got) return null;
  return new Response(got.body, {
    headers: {
      "content-type": m[2] === "svg" ? "image/svg+xml" : "image/png",
      // The address holds the set's own hash: what is there never changes.
      "cache-control": "public, max-age=31536000, immutable",
      etag: got.httpEtag,
      "x-content-type-options": "nosniff",
      ...(m[2] === "svg" ? { "content-security-policy": SVG_CSP } : {}),
    },
  });
}
