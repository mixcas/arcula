// Reading the browser's transcript into page windows.
//
// The browser emits one block per text-bearing page, each introduced by
// `--- page N ---`, in 1-based PDF order (the extraction contract in
// docs/specs/pdf-import.md). The worker chunks the model calls by page, so
// this is the one place that turns those markers back into page ranges.
//
// Pure: no I/O, no model, no Hono — unit-tested beside the merge and the
// prompt builders.

const PAGE_MARKER = /^---\s*page\s+(\d+)\s*---$/i;

export interface TranscriptPage {
  /** 1-based PDF page number. */
  page: number;
  /** The page's lines, without the marker. */
  text: string;
}

/**
 * The transcript as pages. Text before the first marker is page 1's (a
 * caller that forgot the first marker still reads sensibly); text after a
 * marker belongs to that page. Blank pages are kept as an empty `text` when
 * their marker is present, because "this page had a marker" is a fact.
 */
export function transcriptPages(transcript: string): TranscriptPage[] {
  const pages: TranscriptPage[] = [];
  let current: TranscriptPage | null = null;
  let pending: string[] = [];

  const flush = () => {
    if (current === null) {
      if (pending.length > 0) {
        pages.push({ page: 1, text: pending.join("\n") });
      }
      return;
    }
    current.text = pending.join("\n");
    pages.push(current);
  };

  for (const line of transcript.split(/\r?\n/)) {
    const match = PAGE_MARKER.exec(line.trim());
    if (match) {
      flush();
      current = { page: Number(match[1]), text: "" };
      pending = [];
      continue;
    }
    pending.push(line);
  }
  flush();

  return pages;
}

/**
 * The transcript restricted to `[fromPage, toPage]`, markers included, in
 * page order. A chunk's overlap page therefore appears in both adjacent
 * windows exactly as the browser wrote it, which is what lets the merge find
 * a work split across the boundary.
 *
 * A transcript without markers is read as page 1 (see `transcriptPages`), so
 * only the first window carries it.
 */
export function transcriptForPageRange(
  transcript: string,
  fromPage: number,
  toPage: number,
): string {
  const pages = transcriptPages(transcript);
  return pages
    .filter((page) => page.page >= fromPage && page.page <= toPage)
    .map((page) => `--- page ${page.page} ---\n${page.text}`)
    .join("\n");
}
