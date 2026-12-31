import { OPEN_DOCS } from "./engines.ts";

/** Site-relative URLs in an engine's markup point at open-docs, where they live. */
export const absolutize = (html: string) => html.replace(/\b(src|href)="\/(?!\/)/g, `$1="${OPEN_DOCS}/`);
