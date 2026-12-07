/**
 * The preview's fit: one whole page inside the stage, on the shorter axis.
 *
 * Pure so the "always a whole page" promise is a testable decision rather than
 * a number buried in a component. The page keeps its aspect ratio; a stage too
 * small for the padding answers `0` and paints nothing.
 */

export const PREVIEW_PAGE_PADDING = 24;

export interface PreviewSize {
  width: number;
  height: number;
}

export function fitPageToStage(
  stage: PreviewSize,
  page: PreviewSize,
  padding: number = PREVIEW_PAGE_PADDING,
): number {
  const availableWidth = stage.width - padding * 2;
  const availableHeight = stage.height - padding * 2;
  if (availableWidth <= 0 || availableHeight <= 0) {
    return 0;
  }
  return Math.min(availableWidth / page.width, availableHeight / page.height);
}
