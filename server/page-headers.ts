/** The headers of a server-rendered page: the same whether it is made now (render-routes.ts) or was made in advance (in-advance.ts). */
export interface PageFacts {
  pages?: number;
  /** What a renderer laid out but this server does not paint yet. */
  unpainted?: string[];
  /** CSP script sources the page needs (Docxodus's paginator); default: none may run. */
  scriptSrc?: string;
  /** Where page breaks are computed, when not here. */
  paginatedIn?: "browser";
}

export function pageHeaders({ pages, unpainted, scriptSrc, paginatedIn }: PageFacts): Record<string, string> {
  const headers: Record<string, string> = {
    "content-type": "text/html; charset=utf-8",
    // The pages are markup built from an untrusted document: no script from
    // it may run (a javascript: link in the .docx included). Only Docxodus's
    // page loads scripts, and only this site's own (its paginator). Fonts and
    // styles come from jsDelivr; images are inline, or page images from this site (WordCraft, OpenDoc, BetterOffice)
    // ('self', so they also load when this is served over plain http on localhost).
    "content-security-policy":
      `default-src 'none'; script-src ${scriptSrc ?? "'none'"}; style-src 'unsafe-inline' https://cdn.jsdelivr.net; font-src https://cdn.jsdelivr.net data:; img-src 'self' data: https:; base-uri 'none'; form-action 'none'; frame-ancestors 'self'`,
    "x-content-type-options": "nosniff",
  };
  if (pages !== undefined) headers["x-pages"] = String(pages);
  if (paginatedIn) headers["x-paginated-in"] = paginatedIn;
  if (unpainted?.length) headers["x-unpainted"] = unpainted.join(", ");
  return headers;
}

/** An SVG opened by its own address is a document: nothing in it may run or load, whatever the .docx held. */
export const SVG_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox";

/** What is wrong with a page image's address, whichever engine draws it; null when nothing is. */
export function pageQueryProblem(q: { doc?: string; n?: string }): string | null {
  if (!q.doc || !/^[0-9a-f]{16}$/.test(q.doc)) return "doc must be 16 hex digits";
  if (!q.n || !/^[1-9]\d{0,5}$/.test(q.n)) return "n must be a page number, from 1";
  return null;
}
