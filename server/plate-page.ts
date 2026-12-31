/** Plate's server render, styled with the open-docs Plate page's own CSS (its shell head). */
import { absolutize } from "./absolutize.ts";
import { OPEN_DOCS } from "./engines.ts";
import { plateHtml } from "./plate.ts";

/** The markup open-docs puts in its Plate page's head: that page's CSS. */
let head: Promise<string> | undefined;
const plateHead = () =>
  head ??= fetch(`${OPEN_DOCS}/api/shells/plate`, { signal: AbortSignal.timeout(10_000) }).then(async (res) => {
    if (!res.ok) throw new Error(`open-docs answered ${res.status} for Plate's page`);
    return (await res.json()).head ?? "";
  }).catch((e) => {
    head = undefined; // retried on the next request
    throw e;
  });

export const platePageHtml = async (bytes: Uint8Array) => {
  const t0 = performance.now();
  const css = absolutize(await plateHead());
  const headMs = Math.round(performance.now() - t0); // the first render's wait for that page is part of its start
  const made = await plateHtml(bytes, css);
  return { ...made, initMs: made.initMs + headMs };
};
