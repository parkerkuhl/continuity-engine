"use client";

/** Opens the browser's print dialog (Story so far prints or saves as PDF). */
export function PrintButton() {
  return (
    <button type="button" className="btn btn-sm no-print" onClick={() => window.print()}>
      Print or save as PDF
    </button>
  );
}
