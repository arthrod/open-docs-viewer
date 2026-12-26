/**
 * How large one part of a .docx is once unpacked, read from the zip's central
 * directory without unpacking anything. Used to refuse a document before an
 * engine that cannot hold it is asked to (main.http.ts).
 */

/**
 * The uncompressed size in bytes of the part called `name`, as the zip's
 * directory declares it, or null when the zip has no such part or cannot be
 * read. Names are compared the way readers differ about them (case, a leading
 * `./` or `/`, backslashes), and of several parts with that name the largest
 * counts: whichever one an engine takes, it is not larger than this.
 *
 * It is a guard for honest documents. The directory is the sender's word: a
 * crafted zip can declare less than it holds, and a zip64 directory is not
 * read. Unpacking under a hostile document is not what this protects against.
 */
export function partSize(zip: Uint8Array, name: string): number | null {
  const v = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  // The end record is the last 22 bytes, or earlier when the zip carries a comment (at most 65535 bytes).
  let end = -1;
  for (let i = zip.length - 22; i >= 0 && i >= zip.length - 22 - 65535; i--) {
    if (v.getUint32(i, true) === 0x06054b50) {
      end = i;
      break;
    }
  }
  if (end < 0) return null;
  const count = v.getUint16(end + 10, true);
  let at = v.getUint32(end + 16, true);
  const plain = (s: string) => s.replaceAll("\\", "/").replace(/^(\.?\/)+/, "").toLowerCase();
  const want = plain(name);
  const td = new TextDecoder();
  let largest: number | null = null;
  for (let k = 0; k < count; k++) {
    if (at + 46 > zip.length || v.getUint32(at, true) !== 0x02014b50) return largest;
    const nameLen = v.getUint16(at + 28, true), extra = v.getUint16(at + 30, true), comment = v.getUint16(at + 32, true);
    if (at + 46 + nameLen > zip.length) return largest;
    if (plain(td.decode(zip.subarray(at + 46, at + 46 + nameLen))) === want) largest = Math.max(largest ?? 0, v.getUint32(at + 24, true));
    at += 46 + nameLen + extra + comment;
  }
  return largest;
}

/**
 * The largest `word/document.xml` (unpacked bytes) each server renderer is given.
 *
 * Each engine runs in a Worker of its own, which has 128 MB. Measured there on 2026-12-25 with
 * documents of plain paragraphs (scripts/make_lorem.py in open-docs), by pages and by the size of
 * the document XML: docx-editor.dev and BetterOffice render 100 pages (0.37 MB) and run out of
 * memory at 200 (0.73 MB); SuperDoc renders 300 (1.10 MB) and runs out at 500 (1.83 MB). The other
 * nine render the 500 pages. Pictures are not counted, so a document under its limit can still
 * run out: worker.ts answers for that.
 */
export const RENDER_LIMIT: Record<string, number> = { eigenpal: 400_000, betteroffice: 400_000, superdoc: 1_100_000 };

/** What the limit guards against. */
const WHY: Record<string, string> = {
  eigenpal: "larger ones need more memory than the server has",
  betteroffice: "larger ones need more memory than the server has",
  superdoc: "larger ones need more memory than the server has",
};

/** Why `engine` will not be given this document, or null when it will. */
export function tooLarge(engine: string, docx: Uint8Array, limits = RENDER_LIMIT): string | null {
  const limit = limits[engine];
  if (!limit) return null;
  const size = partSize(docx, "word/document.xml");
  if (size == null || size <= limit) return null;
  const mb = (n: number) => (n / 1e6).toFixed(1);
  // Never "1.0 MB; the limit is 1.0 MB" for a document a byte over.
  const said = mb(size) === mb(limit) ? `just over ${mb(limit)}` : mb(size);
  return `this document is too large for this engine's server render (its text and structure unpack to ${said} MB; the limit is ${mb(limit)} MB): ${WHY[engine] ?? "the limit guards the server"}. Open it in the browser render instead.`;
}
