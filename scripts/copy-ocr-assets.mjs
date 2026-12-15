// Copies the free OCR engine files into public/ocr so the app serves them itself.
// No third-party CDN is needed at runtime, and scanning works on a flaky connection.
import { cpSync, mkdirSync, existsSync } from "node:fs";
import { join } from "node:path";

const root = process.cwd();
const nm = (p) => join(root, "node_modules", p);
const out = join(root, "public", "ocr");
const jobs = [
  [nm("tesseract.js/dist/worker.min.js"), join(out, "worker.min.js")],
  [nm("tesseract.js-core/tesseract-core-lstm.wasm.js"), join(out, "core/tesseract-core-lstm.wasm.js")],
  [nm("tesseract.js-core/tesseract-core-simd-lstm.wasm.js"), join(out, "core/tesseract-core-simd-lstm.wasm.js")],
  [nm("@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz"), join(out, "lang/eng.traineddata.gz")],
  [nm("pdfjs-dist/legacy/build/pdf.worker.min.mjs"), join(out, "pdf.worker.min.mjs")],
];
let missing = 0;
for (const [from, to] of jobs) {
  if (!existsSync(from)) { console.warn(`[ocr-assets] missing ${from}. Run npm install.`); missing++; continue; }
  mkdirSync(join(to, ".."), { recursive: true });
  cpSync(from, to);
}
console.log(missing ? `[ocr-assets] copied with ${missing} missing file(s)` : "[ocr-assets] OCR engine files ready in public/ocr");
process.exit(0);
