"use client";
import { extractPaymentDetails } from "./extract";
import type { ExtractedPayment, ExtractionContext, ExtractionProvider, OcrLine } from "./types";

/**
 * Free, on-device extraction: Tesseract.js for images and scanned PDFs, PDF.js for PDFs.
 * Engine files are served from /public/ocr (copied from node_modules at install/build time), so no
 * third-party service, API key or paid plan is involved and the file never leaves the device for OCR.
 */
const ENGINE = "tesseract.js";
const TIMEOUT_MS = 120_000;

type Progress = (m: string) => void;

async function loadBitmap(file: Blob): Promise<ImageBitmap | null> {
  try { return await createImageBitmap(file); } catch { return null; }
}

/** Grayscale, upscale small images, and invert dark-theme screenshots (white-on-dark reads worse). */
async function prepareImage(file: Blob): Promise<HTMLCanvasElement | Blob> {
  const bmp = await loadBitmap(file);
  if (!bmp) return file;
  const scale = bmp.width < 900 ? 2 : bmp.width > 2400 ? 2400 / bmp.width : 1;
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bmp.width * scale);
  canvas.height = Math.round(bmp.height * scale);
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return file;
  ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
  bmp.close?.();
  const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const d = img.data;
  let sum = 0;
  const step = 16;
  let n = 0;
  for (let i = 0; i < d.length; i += 4 * step) { sum += 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]; n++; }
  const dark = sum / Math.max(n, 1) < 110;
  for (let i = 0; i < d.length; i += 4) {
    let g = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    if (dark) g = 255 - g;
    d[i] = d[i + 1] = d[i + 2] = g;
  }
  ctx.putImageData(img, 0, 0);
  return canvas;
}

async function ocrLines(source: HTMLCanvasElement | Blob, onProgress: Progress): Promise<OcrLine[]> {
  const { createWorker } = await import("tesseract.js");
  const worker = await createWorker("eng", 1, {
    workerPath: "/ocr/worker.min.js",
    corePath: "/ocr/core",
    langPath: "/ocr/lang",
    gzip: true,
    logger: (e: { status?: string; progress?: number }) => {
      if (e.status === "recognizing text" && typeof e.progress === "number") onProgress(`Reading screenshot… ${Math.round(e.progress * 100)}%`);
    },
  });
  try {
    await worker.setParameters({ tessedit_pageseg_mode: "4" as never, preserve_interword_spaces: "1" });
    const { data } = await worker.recognize(source);
    return (data.lines ?? []).map(l => ({ text: l.text, confidence: l.confidence, height: l.bbox.y1 - l.bbox.y0 }));
  } finally {
    await worker.terminate();
  }
}

async function pdfLines(file: Blob, onProgress: Progress): Promise<{ lines: OcrLine[]; note?: string }> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  pdfjs.GlobalWorkerOptions.workerSrc = "/ocr/pdf.worker.min.mjs";
  onProgress("Opening PDF…");
  const pdf = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
  const limit = Math.min(pdf.numPages, 3);
  const lines: OcrLine[] = [];
  for (let p = 1; p <= limit; p++) {
    onProgress(`Reading PDF page ${p} of ${limit}…`);
    const page = await pdf.getPage(p);
    const tc = await page.getTextContent();
    const rows = new Map<number, { x: number; s: string; h: number }[]>();
    for (const it of tc.items as { str: string; transform: number[]; height: number }[]) {
      if (!it.str?.trim()) continue;
      const key = Math.round(it.transform[5] / 4);
      const arr = rows.get(key) ?? []; arr.push({ x: it.transform[4], s: it.str, h: it.height }); rows.set(key, arr);
    }
    const textLines = [...rows.entries()].sort((a, b) => b[0] - a[0]).map(([, items]) => ({
      text: items.sort((a, b) => a.x - b.x).map(i => i.s).join(" "), confidence: 100, height: Math.max(...items.map(i => i.h)),
    }));
    if (textLines.map(l => l.text).join("").replace(/\s/g, "").length >= 20) { lines.push(...textLines); continue; }
    // Scanned page without a text layer: render it and OCR the picture.
    const viewport = page.getViewport({ scale: 2 });
    const canvas = document.createElement("canvas");
    canvas.width = Math.ceil(viewport.width); canvas.height = Math.ceil(viewport.height);
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Could not prepare the PDF page for reading.");
    await page.render({ canvasContext: ctx, viewport }).promise;
    lines.push(...await ocrLines(canvas, onProgress));
    canvas.width = 0; canvas.height = 0;
  }
  return { lines, note: pdf.numPages > limit ? `Only the first ${limit} pages were read. Check the rest yourself.` : undefined };
}

function withTimeout<T>(p: Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("Reading took too long. Try a smaller or sharper image.")), TIMEOUT_MS);
    p.then(v => { clearTimeout(t); resolve(v); }, e => { clearTimeout(t); reject(e); });
  });
}

export function failedExtraction(message: string): ExtractedPayment {
  return {
    ...extractPaymentDetails([], { engine: ENGINE }),
    error: message,
    notes: [`Automatic reading did not finish: ${message} Enter the details from the screenshot.`],
  };
}

export const browserProvider: ExtractionProvider = {
  id: "browser-tesseract",
  label: "Free on-device OCR (Tesseract.js + PDF.js)",
  async extract(file: File | Blob, ctx: ExtractionContext): Promise<ExtractedPayment> {
    const progress = ctx.onProgress ?? (() => {});
    try {
      return await withTimeout((async () => {
        let lines: OcrLine[]; let note: string | undefined;
        if (ctx.mimeType === "application/pdf") ({ lines, note } = await pdfLines(file, progress));
        else {
          progress("Preparing screenshot…");
          lines = await ocrLines(await prepareImage(file), progress);
        }
        const result = extractPaymentDetails(lines, { engine: ENGINE });
        if (note) result.notes.push(note);
        return result;
      })());
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Unexpected error.";
      return failedExtraction(/fetch|load|network|import/i.test(msg) ? "The reading engine could not be loaded. Check your connection and try again." : msg);
    }
  },
};
