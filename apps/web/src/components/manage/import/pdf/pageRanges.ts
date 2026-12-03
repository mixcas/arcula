/**
 * Page numbers as the review's copy names them.
 *
 * Consecutive pages compress into an en-dashed range and non-consecutive ones
 * join with "and": a 12-page scan should read "pages 3–9 and 12", not twelve
 * numbers. The list is sorted and deduplicated first, because the pages reach
 * here from a scan set rather than from the document's order.
 */

const compress = (pages: readonly number[]): string[] => {
  const sorted = [...new Set(pages)]
    .filter((page) => Number.isInteger(page) && page > 0)
    .sort((left, right) => left - right);
  const parts: string[] = [];
  let start: number | null = null;
  let previous: number | null = null;

  for (const page of sorted) {
    if (start === null) {
      start = page;
      previous = page;
      continue;
    }
    if (previous !== null && page === previous + 1) {
      previous = page;
      continue;
    }
    parts.push(start === previous ? `${start}` : `${start}–${previous}`);
    start = page;
    previous = page;
  }
  if (start !== null) {
    parts.push(start === previous ? `${start}` : `${start}–${previous}`);
  }
  return parts;
};

/** "Page 4", "Pages 2–4", or "Pages 2–4 and 7". */
export const formatPageList = (pages: readonly number[]): string => {
  const parts = compress(pages);
  if (parts.length === 0) return "Pages";
  return `${pages.length === 1 ? "Page" : "Pages"} ${parts.join(" and ")}`;
};

/**
 * The scanned-page notice's one sentence. A single scan has one work to check;
 * several have several, and the plural is the sentence's own fact rather than
 * a re-count of the compressed list.
 */
export const scanNotice = (pages: readonly number[]): string => {
  const list = formatPageList(pages);
  return pages.length === 1
    ? `${list} was read as an image, so its work may need a closer check.`
    : `${list} were read as images, so their works may need a closer check.`;
};
