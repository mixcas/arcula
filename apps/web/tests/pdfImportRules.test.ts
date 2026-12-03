import { describe, expect, it } from "vitest";
import { MAX_PDF_IMPORT_BYTES, MAX_PDF_IMPORT_PAGES } from "@arcula/shared";
import {
  pdfFileRefusal,
  pdfPageLimitRefused,
} from "@/components/manage/import/pdf/pdfLimits";
import { pdfDocumentOptions } from "@/components/manage/import/pdf/pdfDocumentOptions";

/**
 * The two upfront refusals and the parser options, tested as decisions.
 *
 * The caps are the shared package's; what is pinned here is the enforcement
 * boundary — exactly 150 pages and exactly 350 MiB are allowed, one over is
 * refused — plus the two pdf.js flags whose wrong value fails silently in a
 * browser (zero image pixels, no throw).
 */

describe("the PDF import's upfront refusals", () => {
  it("allows the page ceiling and refuses one page over", () => {
    expect(pdfPageLimitRefused(MAX_PDF_IMPORT_PAGES)).toBe(false);
    expect(pdfPageLimitRefused(MAX_PDF_IMPORT_PAGES + 1)).toBe(true);
  });

  it("allows a file at the byte cap and refuses a byte over", () => {
    const pdf = { name: "catalogue.pdf", type: "application/pdf" };
    expect(pdfFileRefusal({ ...pdf, size: MAX_PDF_IMPORT_BYTES })).toBeNull();
    expect(pdfFileRefusal({ ...pdf, size: MAX_PDF_IMPORT_BYTES + 1 })).toMatch(
      /larger than 350 MB/,
    );
  });

  it("refuses a non-PDF by neither type nor extension", () => {
    expect(
      pdfFileRefusal({ name: "photo.jpg", type: "image/jpeg", size: 100 }),
    ).toMatch(/not a PDF/);
    // A browser that reports the generic type still passes on the extension,
    // which is what the person can actually see.
    expect(
      pdfFileRefusal({
        name: "catalogue.PDF",
        type: "application/octet-stream",
        size: 100,
      }),
    ).toBeNull();
  });
});

describe("the extractor's pdf.js options", () => {
  it("disables both silent-failure decoders and runs on our one worker", () => {
    const options = pdfDocumentOptions(new ArrayBuffer(8));

    // The research measured a browser proxy returning zero images with no
    // throw; Node does not reproduce it, so these flags can only be pinned.
    expect(options.isOffscreenCanvasSupported).toBe(false);
    expect(options.isImageDecoderSupported).toBe(false);
    // pdf.js runs on the module worker's own event loop, not a nested worker.
    expect(options.disableWorker).toBe(true);
  });
});
