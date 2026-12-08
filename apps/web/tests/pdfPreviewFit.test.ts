import { describe, expect, it } from "vitest";

import {
  PREVIEW_PAGE_PADDING,
  fitPageToStage,
} from "@/components/pdf/builder/pdfPreviewFit";

/**
 * The preview's one geometry decision, tier 1: one whole page inside the stage,
 * fitted by the shorter axis, with the stage's padding on both sides.
 */
describe("fitPageToStage", () => {
  const letter = { width: 612, height: 792 };

  it("fits by height in a wide stage", () => {
    const scale = fitPageToStage({ width: 1041, height: 616 }, letter);

    expect(scale).toBeCloseTo((616 - PREVIEW_PAGE_PADDING * 2) / letter.height);
  });

  it("fits by width in a tall stage", () => {
    const scale = fitPageToStage({ width: 500, height: 900 }, letter);

    expect(scale).toBeCloseTo((500 - PREVIEW_PAGE_PADDING * 2) / letter.width);
  });

  it("keeps the page's aspect ratio", () => {
    const scale = fitPageToStage({ width: 700, height: 500 }, letter);

    expect(letter.width * scale).toBeCloseTo(
      (letter.width * 452) / letter.height,
    );
    expect(letter.width * scale).toBeLessThan(700 - PREVIEW_PAGE_PADDING * 2);
  });

  it("uses the padding on both axes: a page plus padding exactly fills", () => {
    expect(
      fitPageToStage(
        {
          width: letter.width + PREVIEW_PAGE_PADDING * 2,
          height: letter.height + PREVIEW_PAGE_PADDING * 2,
        },
        letter,
      ),
    ).toBeCloseTo(1);
  });

  it("paints nothing when the padding alone does not fit", () => {
    expect(fitPageToStage({ width: 40, height: 40 }, letter)).toBe(0);
  });
});
