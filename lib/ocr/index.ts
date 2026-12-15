import type { ExtractionProvider } from "./types";

export * from "./types";
export { extractPaymentDetails } from "./extract";

/**
 * Provider registry. Today only the free in-browser engine exists. To add a stronger AI provider later:
 *  1. implement `ExtractionProvider` (return an `ExtractedPayment`; a server call is fine),
 *  2. register it below and select it with NEXT_PUBLIC_EXTRACTION_PROVIDER.
 * The upload, review and approval code never needs to change.
 */
export async function getExtractionProvider(): Promise<ExtractionProvider> {
  const wanted = process.env.NEXT_PUBLIC_EXTRACTION_PROVIDER ?? "browser-tesseract";
  switch (wanted) {
    case "browser-tesseract":
    default:
      return (await import("./browser")).browserProvider;
  }
}
