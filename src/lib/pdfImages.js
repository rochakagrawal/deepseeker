/**
 * Pull the page pictures out of a scanned PDF.
 *
 * A scan has no text layer; what it has is one image per page, and most
 * scanners store that image as a JPEG (`/DCTDecode`). Extracting those bytes
 * needs no renderer and no browser, which is what makes OCR possible inside the
 * free plan. A PDF that stores pages as fax (CCITT) or JBIG2 returns nothing
 * here, and the caller says so rather than guessing.
 */

const MIN_BYTES = 4_000; // tiny images are logos, not pages
const MAX_IMAGES = 4;

/** Locate `stream ... endstream` payloads whose dictionary says DCTDecode. */
export function pdfJpegImages(bytes, limit = MAX_IMAGES) {
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const text = new TextDecoder("latin1").decode(data);
  const images = [];
  let from = 0;

  while (images.length < limit) {
    const subtype = text.indexOf("/Subtype", from);
    if (subtype < 0) break;
    // The dictionary ends at the matching stream keyword.
    const streamAt = text.indexOf("stream", subtype);
    if (streamAt < 0) break;
    const dict = text.slice(subtype, streamAt);
    const isImage = /\/Image\b/.test(dict);
    const isJpeg = /\/DCTDecode\b/.test(dict);
    from = streamAt + 6;
    if (!isImage || !isJpeg) continue;

    // Skip the EOL that follows the keyword, then take bytes up to endstream.
    let start = streamAt + "stream".length;
    if (text[start] === "\r") start += 1;
    if (text[start] === "\n") start += 1;
    const end = text.indexOf("endstream", start);
    if (end < 0) break;
    from = end + 9;

    // JPEG starts with FFD8 and ends with FFD9; slice by those markers so a
    // stray EOL in the PDF does not corrupt the image.
    const slice = data.subarray(start, end);
    let first = -1;
    for (let i = 0; i + 1 < slice.length; i += 1) {
      if (slice[i] === 0xff && slice[i + 1] === 0xd8) {
        first = i;
        break;
      }
    }
    if (first < 0) continue;
    let last = -1;
    for (let i = slice.length - 2; i >= first; i -= 1) {
      if (slice[i] === 0xff && slice[i + 1] === 0xd9) {
        last = i + 2;
        break;
      }
    }
    if (last < 0) continue;
    const jpeg = slice.subarray(first, last);
    if (jpeg.length < MIN_BYTES) continue;
    images.push(jpeg);
  }

  return images;
}
