/**
 * Diagram export, on the device.
 *
 * The app already has the Mermaid SVG, so a download needs no server: rasterise
 * it here, and wrap the raster in a one-page PDF. That works on every machine,
 * including iOS, where there is no shell, no headless browser and no TeX. A
 * Worker cannot draw a better vector PDF than the one it already writes, but
 * the device can export the diagram the client has drawn.
 *
 * The PDF embeds a JPEG, not the PNG: PDF has no PNG image type, and re-encoding
 * 8-bit RGB bytes would need a deflate implementation on older Safari. At 3x
 * scale a line diagram is print-clean either way.
 */

const A4 = { width: 595.28, height: 841.89 };
const MARGIN = 28;
/** iOS refuses very large canvases; cap the raster, not the page. */
const MAX_SIDE = 4096;
const MAX_AREA = 16_000_000;

export type ExportResult = { blob: Blob; filename: string };

/** PNG header: width and height are the two 32-bit big-endian words at 16. */
export function pngSize(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes.length < 24) return null;
  const signature = [137, 80, 78, 71, 13, 10, 26, 10];
  if (!signature.every((value, index) => bytes[index] === value)) return null;
  const read = (offset: number) =>
    ((bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]) >>> 0;
  return { width: read(16), height: read(20) };
}

/** JPEG dimensions, from the frame header. Used to size the PDF page. */
export function jpegSize(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let offset = 2;
  while (offset + 9 < bytes.length) {
    if (bytes[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    const marker = bytes[offset + 1];
    // SOF0..SOF15 except DHT (C4), JPG (C8) and DAC (CC) carry the frame size.
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      const height = (bytes[offset + 5] << 8) | bytes[offset + 6];
      const width = (bytes[offset + 7] << 8) | bytes[offset + 8];
      return width > 0 && height > 0 ? { width, height } : null;
    }
    const length = (bytes[offset + 2] << 8) | bytes[offset + 3];
    if (length < 2) return null;
    offset += 2 + length;
  }
  return null;
}

/**
 * A one-page PDF holding one JPEG, fitted to A4 with a margin.
 *
 * Written by hand: the objects, a cross-reference table and a content stream
 * that scales the image. No dependency, no font, no network.
 */
export function pdfFromJpeg(jpeg: Uint8Array, width: number, height: number): Uint8Array {
  const landscape = width > height;
  const pageW = landscape ? A4.height : A4.width;
  const pageH = landscape ? A4.width : A4.height;
  const scale = Math.min((pageW - MARGIN * 2) / width, (pageH - MARGIN * 2) / height);
  const drawW = width * scale;
  const drawH = height * scale;
  const x = (pageW - drawW) / 2;
  const y = (pageH - drawH) / 2;

  const encoder = new TextEncoder();
  const parts: Uint8Array[] = [];
  const offsets: number[] = [];
  let length = 0;
  const push = (value: string | Uint8Array) => {
    const bytes = typeof value === "string" ? encoder.encode(value) : value;
    parts.push(bytes);
    length += bytes.length;
  };
  const object = (id: number, body: string | Uint8Array) => {
    offsets[id] = length;
    push(`${id} 0 obj\n`);
    push(body);
    push("\nendobj\n");
  };

  push("%PDF-1.4\n");
  object(1, "<< /Type /Catalog /Pages 2 0 R >>");
  object(2, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>");
  object(
    3,
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageW.toFixed(2)} ${pageH.toFixed(2)}] ` +
      `/Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>`,
  );
  const header = encoder.encode(
    `<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} ` +
      `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\nstream\n`,
  );
  offsets[4] = length;
  push("4 0 obj\n");
  push(header);
  push(jpeg);
  push("\nendstream\nendobj\n");

  const content = `q\n${drawW.toFixed(2)} 0 0 ${drawH.toFixed(2)} ${x.toFixed(2)} ${y.toFixed(2)} cm\n/Im0 Do\nQ\n`;
  object(5, `<< /Length ${content.length} >>\nstream\n${content}endstream`);

  const xrefStart = length;
  let xref = "xref\n0 6\n0000000000 65535 f \n";
  for (let id = 1; id <= 5; id += 1) {
    xref += `${String(offsets[id]).padStart(10, "0")} 00000 n \n`;
  }
  push(xref);
  push(`trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`);

  const out = new Uint8Array(length);
  let cursor = 0;
  for (const part of parts) {
    out.set(part, cursor);
    cursor += part.length;
  }
  return out;
}

/** Scale that keeps a big diagram inside what iOS will rasterise. */
export function exportScale(width: number, height: number, preferred = 3): number {
  const bySide = Math.min(MAX_SIDE / Math.max(1, width), MAX_SIDE / Math.max(1, height));
  const byArea = Math.sqrt(MAX_AREA / Math.max(1, width * height));
  // A diagram wider than the side limit is scaled below 1 rather than refused:
  // a smaller image is useful, a blank canvas is not.
  return Math.max(0.25, Math.min(preferred, bySide, byArea));
}

const readSvgSize = (svg: SVGSVGElement): { width: number; height: number } => {
  const box = svg.viewBox?.baseVal;
  if (box && box.width > 0 && box.height > 0) return { width: box.width, height: box.height };
  const rect = svg.getBoundingClientRect();
  return { width: Math.max(1, rect.width || 800), height: Math.max(1, rect.height || 600) };
};

/** A standalone SVG document: namespaces, pixel size, no page CSS. */
export function standaloneSvg(svg: SVGSVGElement): string {
  const clone = svg.cloneNode(true) as SVGSVGElement;
  const { width, height } = readSvgSize(svg);
  clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
  clone.setAttribute("xmlns:xlink", "http://www.w3.org/1999/xlink");
  clone.setAttribute("width", String(Math.ceil(width)));
  clone.setAttribute("height", String(Math.ceil(height)));
  clone.style.maxWidth = "";
  return new XMLSerializer().serializeToString(clone);
}

export function svgToCanvas(svg: SVGSVGElement, scale = 3): Promise<HTMLCanvasElement> {
  document.documentElement.dataset.diagramExport = "svg-start";
  const { width, height } = readSvgSize(svg);
  const factor = exportScale(width, height, scale);
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(width * factor));
  canvas.height = Math.max(1, Math.round(height * factor));
  const markup = standaloneSvg(svg);
  // A data URL, not a blob URL: iOS rasterises data URLs reliably and needs no
  // revoke.
  const source = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(markup)}`;
  return new Promise((resolve, reject) => {
    const image = new Image();
    const timer = setTimeout(() => reject(new Error("Drawing the diagram timed out.")), 15_000);
    image.onload = () => {
      document.documentElement.dataset.diagramExport = "svg-loaded";
      // Exceptions thrown inside an event handler do not reject the outer
      // promise: a tainted canvas used to leave the export spinning forever.
      try {
        const context = canvas.getContext("2d");
        if (!context) throw new Error("This browser cannot draw the diagram.");
        // White paper, so a transparent diagram is not black on some viewers.
        context.fillStyle = "#ffffff";
        context.fillRect(0, 0, canvas.width, canvas.height);
        context.drawImage(image, 0, 0, canvas.width, canvas.height);
        document.documentElement.dataset.diagramExport = "svg-drawn";
        clearTimeout(timer);
        resolve(canvas);
      } catch (error) {
        clearTimeout(timer);
        reject(error instanceof Error ? error : new Error("The diagram could not be drawn."));
      }
    };
    image.onerror = () => {
      clearTimeout(timer);
      reject(new Error("The diagram could not be drawn."));
    };
    image.src = source;
  });
}

const blobFromCanvas = (canvas: HTMLCanvasElement, type: string, quality?: number): Promise<Blob> => {
  // toDataURL is synchronous and reliable in iOS Safari. canvas.toBlob can
  // stay pending for tens of seconds in a background tab on some Chrome builds,
  // leaving the export button spinning with no error.
  document.documentElement.dataset.diagramExport = `encode-${type}`;
  document.documentElement.dataset.diagramExportSize = `${canvas.width}x${canvas.height}`;
  try {
    const url = canvas.toDataURL(type, quality);
    const comma = url.indexOf(",");
    if (comma < 0) return Promise.reject(new Error("The image could not be encoded."));
    const binary = atob(url.slice(comma + 1));
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
    document.documentElement.dataset.diagramExport = "encoded";
    return Promise.resolve(new Blob([bytes], { type }));
  } catch (error) {
    return Promise.reject(error instanceof Error ? error : new Error("The image could not be encoded."));
  }
}

export async function exportDiagramPng(svg: SVGSVGElement): Promise<Blob> {
  const canvas = await svgToCanvas(svg, 3);
  return blobFromCanvas(canvas, "image/png");
}

export async function exportDiagramPdf(svg: SVGSVGElement): Promise<Blob> {
  const canvas = await svgToCanvas(svg, 3);
  const jpeg = new Uint8Array(await (await blobFromCanvas(canvas, "image/jpeg", 0.95)).arrayBuffer());
  const size = jpegSize(jpeg) ?? { width: canvas.width, height: canvas.height };
  const pdf = pdfFromJpeg(jpeg, size.width, size.height);
  // Slice to a plain ArrayBuffer: BlobPart does not accept a SharedArrayBuffer
  // view, and this buffer is ours alone.
  const bytes = pdf.buffer.slice(pdf.byteOffset, pdf.byteOffset + pdf.byteLength) as ArrayBuffer;
  return new Blob([bytes], { type: "application/pdf" });
}

/**
 * Give the file to the device.
 *
 * iOS has no downloads folder: Web Share with a file is the way to save to
 * Files, Photos or send it on. Where sharing files is unavailable, an anchor
 * download works; where even that fails, a new tab shows the image so it can be
 * long-pressed and saved.
 */
export async function saveOrShare(blob: Blob, filename: string): Promise<"shared" | "downloaded" | "opened"> {
  document.documentElement.dataset.diagramExport = "save-start";
  const file = new File([blob], filename, { type: blob.type });
  const nav = navigator as Navigator & { canShare?: (data: ShareData) => boolean };
  // Desktop Chrome can share files too, but its share sheet can stay pending in
  // a kiosk or automated browser. Share is for a real touch device (iOS, where
  // it is the way to save to Files); desktop gets an immediate download.
  // iOS has no downloads folder, so Files/Photos via Web Share is the right
  // destination. A touchscreen Mac or desktop Chrome also advertises sharing,
  // but its native sheet can stay pending in an embedded/automated browser.
  // Restrict sharing to iOS; every other machine gets a normal download.
  const iOS =
    /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  if (iOS && typeof nav.share === "function" && nav.canShare?.({ files: [file] })) {
    try {
      await nav.share({ files: [file], title: filename });
      return "shared";
    } catch (error) {
      // A cancelled share is not a failure; anything else falls through.
      if ((error as { name?: string })?.name === "AbortError") return "shared";
    }
  }
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.rel = "noopener";
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  // Safari needs the URL alive until the download starts.
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
  return "downloaded";
}
