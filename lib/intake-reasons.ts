export interface IntakeReason { code: string; field?: string; detail?: string; confidence?: number; required?: number }

const fieldName: Record<string, string> = { amount: "amount", paidAt: "date", status: "payment status", referenceId: "transaction ID" };

/** Plain-language explanation of why a payment proof was not recorded automatically. */
export function describeReason(r: IntakeReason): string {
  switch (r.code) {
    case "amount_missing": return "The amount could not be read. Enter it from the screenshot.";
    case "amount_ambiguous": return "More than one amount was found. Choose the correct one.";
    case "amount_out_of_range": return "The amount looks unrealistic. Check the digits.";
    case "status_pending": return "The payment looks pending. Only successful payments can be recorded.";
    case "status_failed": return "The payment looks failed. Only successful payments can be recorded.";
    case "status_unclear": return "The payment status is not clearly shown as successful.";
    case "date_missing": return "The payment date could not be read.";
    case "date_in_future": return "The payment date is in the future. Check it.";
    case "date_too_old": return "The payment is more than 90 days old. Check the date.";
    case "reference_missing": return "No transaction ID / UTR was found, so duplicates cannot be checked.";
    case "duplicate_reference": return r.detail === "already_uploaded"
      ? "Another upload with the same transaction ID is already waiting or recorded."
      : "A payment with this transaction ID is already recorded. Reject this upload unless it is a different payment.";
    case "duplicate_screenshot": return r.detail === "already_uploaded"
      ? "This exact screenshot was already uploaded."
      : "This exact screenshot is already recorded. Reject it unless it is a different payment.";
    case "duplicate_transaction": return "Another team member recorded this same payment at the same moment.";
    case "low_confidence": return `The ${fieldName[r.field ?? ""] ?? "text"} was hard to read (${Math.round(r.confidence ?? 0)}% sure, ${Math.round(r.required ?? 0)}% needed). Please check it.`;
    case "confidence_unavailable": return "Reading confidence is unavailable for this upload. Please check every field.";
    case "ocr_failed": return "Automatic reading failed. Enter the details from the screenshot.";
    case "auto_record_disabled": return "Automatic recording is switched off for this business.";
    case "posting_failed": return "Automatic recording hit a problem, so nothing was recorded. Please confirm manually.";
    default: return "This upload needs a quick check.";
  }
}
