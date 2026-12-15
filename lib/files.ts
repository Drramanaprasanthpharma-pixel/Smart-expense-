export const ALLOWED_MIME = ["image/jpeg", "image/png", "image/webp", "application/pdf"] as const;
export const MAX_BYTES = 10 * 1024 * 1024;

export function validateProofFile(file: { type: string; size: number }): string | null {
  if (!file.size) return "That file is empty.";
  if (!(ALLOWED_MIME as readonly string[]).includes(file.type)) return "Use a JPG, PNG, WEBP or PDF file.";
  if (file.size > MAX_BYTES) return "The file must be 10 MB or smaller.";
  return null;
}

/** SHA-256 of the file bytes. Used to stop the same screenshot being recorded twice. */
export async function sha256Hex(file: Blob): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
  return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, "0")).join("");
}

export function extensionFor(mime: string): string {
  return ({ "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "application/pdf": "pdf" } as Record<string, string>)[mime] ?? "bin";
}
