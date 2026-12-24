/**
 * The engines, from the open-docs registry (one source of truth), with how each is made view-only
 * here. server/registry.json is a copy of editors.benchmarks.law/api/registry.json; `pnpm run
 * registry` refreshes it when an engine or its makers change there.
 */
import NO_SERVER_JSON from "./no-server.json" with { type: "json" };
import editors from "./registry.json" with { type: "json" };

/** Where the browser loads each engine's adapter from. */
export const OPEN_DOCS = "https://open-docs.cicero-im.workers.dev";

export interface Maker {
  name: string;
  kind: "company" | "person";
  linkedin?: string;
  github?: string;
}

export interface Engine {
  slug: string;
  /** Who builds it (open-docs registry `makers`): verified LinkedIn, else GitHub. */
  makers?: Maker[];
  name: string;
  license: string;
  packages: string[];
  repo: string;
  /** Its section of benchmarks.law/editors-trial/vendor-notes, when it has one. */
  vendorNote?: string | null;
  proprietary: boolean;
  /** Renders in a cross-origin frame on its vendor's servers (Microsoft, Google). */
  frame: boolean;
  /** How this page makes it view-only (the library's own mechanism). */
  readOnly: string;
  /** It has no read-only mode, so its page here can still be edited (WordCraft, Univer, the demo builds). */
  editable: boolean;
}

const READ_ONLY: Record<string, string> = {
  "canvas-editor": "canvas-editor's EditorMode.READONLY; our toolbar hidden",
  "docxodus": "Docxodus's paginated page view: convertDocxToHtml (Paginated) + paginateHtml",
  "superdoc": 'SuperDoc documentMode "viewing"; no toolbar',
  "plate": "PlateContent readOnly; our toolbar hidden",
  "docen": 'docen editable="false" (its ribbon always shows, by design)',
  "eigenpal": 'docx-editor.dev mode="view"',
  "folio": "folio readOnly (hides its toolbar and rulers)",
  "wordcraft": "WordCraft's web build has no read-only mode: still editable here",
  "react-docx": 'react-docx mode "read-only"',
  "univer": "Univer has no read-only switch in its docs preset; still editable here (text only, read by this site)",
  "opendoc": "OpenDoc's review mode \"viewing\" (its ribbon stays)",
  "betteroffice": "BetterOffice readOnly (hides its toolbar and rulers)",
  "onlyoffice": 'OnlyOffice editorConfig.mode "view"',
  "genoffice": "GenOffice's demo build has no read-only mode: still editable here",
  "office-open": "office-open has no editor: the page is an outline of what its parser read",
  "fidus-writer": "Fidus Writer's demo build has no read-only mode: still editable here",
  "docs-plus": "docs.plus's demo build has no read-only mode: still editable here",
  "word-online": "Microsoft's embed viewer, rendered on Microsoft's servers",
  "google-viewer": "Google's embed viewer, rendered on Google's servers",
  "apryse": "WebViewer annotation read-only, View ribbon only (no key: demo mode, watermark)",
  "nutrient": "readOnly view state, navigation toolbar only (no key: trial mode, watermark)",
};

/**
 * Why an engine has no server route (`/r/<slug>`), one entry per engine without one.
 * `cell` is what a table says in place of a measurement; `why` is the whole reason;
 * `status` tells "would need a browser or native code" from "possible, not built".
 * scripts/readme_tables.py reads the same file for the README.
 */
export interface NoServer {
  status: "needs-a-browser" | "needs-native" | "not-built";
  cell: string;
  why: string;
}
export const NO_SERVER = NO_SERVER_JSON as Record<string, NoServer>;
/** What a table cell says for an engine with no server route. */
export const noServerCell = (slug: string): string => NO_SERVER[slug]?.cell ?? "no server route";

// deno-lint-ignore no-explicit-any
export const ENGINES: Engine[] = (editors as any[]).map((e) => ({
  slug: e.slug,
  name: e.name,
  license: e.license,
  packages: e.packages,
  repo: e.repo,
  vendorNote: e.vendorNote,
  proprietary: e.kind === "viewer",
  frame: e.opensFiles === false,
  readOnly: READ_ONLY[e.slug] ?? "",
  editable: /still editable/.test(READ_ONLY[e.slug] ?? ""),
  makers: e.makers ?? [],
}));
