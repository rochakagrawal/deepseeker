const { exportScale, jpegSize, pdfFromJpeg, pngSize } = await import(
  "../../webapp/src/services/markdown/diagramExport.ts"
);

// A minimal JPEG with one SOF0 frame header: FFD8, then FFC0 with a length,
// precision, height and width. Enough for the dimension reader the PDF needs.
const jpeg = new Uint8Array([
  0xff, 0xd8,
  0xff, 0xc0, 0x00, 0x11, 0x08, 0x02, 0x58, 0x03, 0x20,
  0x03, 0x01, 0x11, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01,
  0xff, 0xd9,
]);
const size = jpegSize(jpeg);
console.log(`jpeg=${size ? `${size.width}x${size.height}` : "null"}`);

const pdf = pdfFromJpeg(jpeg, size.width, size.height);
const text = new TextDecoder("latin1").decode(pdf);
console.log(`header=${text.startsWith("%PDF-1.4") ? "ok" : "bad"}`);
console.log(`width=${/\/Width 800/.test(text) ? "ok" : "bad"}`);
console.log(`height=${/\/Height 600/.test(text) ? "ok" : "bad"}`);
console.log(`filter=${/\/DCTDecode/.test(text) ? "ok" : "bad"}`);
console.log(`pages=${(text.match(/\/Type \/Page\b/g) || []).length}`);
console.log(`landscape=${/MediaBox \[0 0 841\.89 595\.28\]/.test(text) ? "yes" : "no"}`);
console.log(`xref=${/startxref\n\d+\n%%EOF/.test(text) ? "ok" : "bad"}`);

// A PNG signature with 32-bit dimensions.
const png = new Uint8Array(24);
png.set([137, 80, 78, 71, 13, 10, 26, 10], 0);
png.set([0, 0, 0x03, 0x20], 16);
png.set([0, 0, 0x02, 0x58], 20);
const pngInfo = pngSize(png);
console.log(`png=${pngInfo ? `${pngInfo.width}x${pngInfo.height}` : "null"}`);

// iOS refuses enormous canvases, so a big diagram is downscaled rather than
// producing a blank image.
const big = exportScale(10000, 1000);
console.log(`bigScale=${big >= 0.25 && 10000 * big <= 4096 ? "capped" : "bad"}`);
const small = exportScale(400, 300);
console.log(`smallScale=${small === 3 ? "three" : small}`);
