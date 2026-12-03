// Deterministic candidate linking: which extracted photo belongs to which row.
//
// The browser has already decided what is a photo; this module decides where
// it goes using only geometry and the page text the browser also captured.
// No model runs here, so the same PDF and the same extraction always link the
// same way.
//
// The rules, in order (docs/specs/pdf-import.md, "Deterministic photo
// linking"):
//
//   1. A full-page scan and an image repeated on three or more pages (a logo)
//      are never auto-assigned; they wait in the tray.
//   2. A row's pages are its `sourcePages` plus any page whose text names its
//      normalised title, when that title is a real one (four characters or
//      more and not "untitled").
//   3. On a page only one row maps to, its one eligible candidate is that
//      row's. Several candidates need one caption-proximity winner with the
//      same 1.5× margin; otherwise they all wait in the tray.
//   4. On a page several rows map to, a candidate is assigned only to its
//      mutual nearest caption anchor, and only when that anchor is at least
//      1.5× closer than the runner-up. A tie assigns nobody.
//   5. A candidate moves to at most one row: the function returns each entry
//      id once.
//
// Everything unassigned stays in the tray by omission; the caller shows every
// candidate the result does not name.

import {
  MAX_ARTWORK_PHOTOS,
  type PdfCandidate,
  type PdfPageLine,
  type PdfPageText,
} from "@arcula/shared";
import { normalisePdfText } from "./merge";

/** Repeated on this many pages or more: a logo, not an artwork photo. */
const LOGO_PAGE_THRESHOLD = 3;

/** A caption winner must be this many times closer than the runner-up. */
const MARGIN = 1.5;

/** A title shorter than this is too generic to name a page. */
const MIN_TITLE_LENGTH = 4;

export interface LinkRow {
  title?: string;
  artistName?: string;
  sourcePages?: readonly number[];
}

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

const boxOf = (line: PdfPageLine): Box => ({
  x: line.x,
  y: line.y,
  width: line.width,
  height: line.height,
});

const boxOfCandidate = (candidate: PdfCandidate): Box => candidate.bounds;

/** The title that may name a page or anchor a caption. */
const usableTitle = (title: string | undefined): string | null => {
  const normalised = normalisePdfText(title);
  return normalised.length >= MIN_TITLE_LENGTH && normalised !== "untitled"
    ? normalised
    : null;
};

/** Reading order: top to bottom, then left to right. */
const compareReadingOrder = (
  a: { y: number; x: number },
  b: { y: number; x: number },
): number => a.y - b.y || a.x - b.x;

const firstLineMatching = (
  lines: readonly PdfPageLine[],
  needle: string,
): PdfPageLine | null => {
  const match = [...lines]
    .sort((left, right) =>
      compareReadingOrder({ x: left.x, y: left.y }, { x: right.x, y: right.y }),
    )
    .find((line) => normalisePdfText(line.text).includes(needle));
  return match ?? null;
};

/**
 * The caption box for a row on a page: the line naming its title, or — when
 * no line does — the line naming its artist. `null` means the page gives this
 * row no geometric anchor, so it cannot win a multi-work page.
 */
const anchorOf = (row: LinkRow, page: PdfPageText): Box | null => {
  const title = usableTitle(row.title);
  if (title !== null) {
    const line = firstLineMatching(page.lines, title);
    if (line !== null) return boxOf(line);
  }
  const artist = normalisePdfText(row.artistName);
  if (artist !== "") {
    const line = firstLineMatching(page.lines, artist);
    if (line !== null) return boxOf(line);
  }
  return null;
};

/**
 * The shortest distance between a candidate's box and a caption's box.
 *
 * Zero when they overlap; otherwise the Euclidean gap, which treats "beside"
 * and "above/below" alike without a layout-specific weight. A per-layout
 * preference would be a guess the document need not share.
 */
const distance = (candidate: Box, caption: Box): number => {
  const dx = Math.max(
    0,
    Math.max(
      candidate.x - (caption.x + caption.width),
      caption.x - (candidate.x + candidate.width),
    ),
  );
  const dy = Math.max(
    0,
    Math.max(
      candidate.y - (caption.y + caption.height),
      caption.y - (candidate.y + candidate.height),
    ),
  );
  return Math.hypot(dx, dy);
};

const isEligibleForAuto = (candidate: PdfCandidate): boolean => {
  if (candidate.fullPage) return false;
  const pages = new Set(candidate.pages ?? [candidate.page]);
  return pages.size < LOGO_PAGE_THRESHOLD;
};

interface Ranked<T> {
  value: T;
  distance: number;
}

/** Ascending distance; ties keep the original order only for determinism. */
const byDistance = <T>(left: Ranked<T>, right: Ranked<T>): number =>
  left.distance - right.distance;

/**
 * Link every candidate to at most one row and return each row's entry ids in
 * display order (the index matches `rows`).
 *
 * The caller keeps every candidate the result omits: that is the tray.
 */
export function linkCandidates(
  rows: readonly LinkRow[],
  candidates: readonly PdfCandidate[],
  pageText: readonly PdfPageText[],
): string[][] {
  const assignments: string[][] = rows.map(() => []);
  const assigned = new Set<string>();
  const pages = new Map<number, PdfPageText>(
    pageText.map((page) => [page.page, page]),
  );

  // Rule 2: the row's page set, from `sourcePages` and the pages naming its
  // title in the positioned text.
  const rowsByPage = new Map<number, number[]>();
  rows.forEach((row, rowIndex) => {
    const pageSet = new Set(row.sourcePages ?? []);
    const title = usableTitle(row.title);
    if (title !== null) {
      for (const page of pageText) {
        if (
          page.lines.some((line) => normalisePdfText(line.text).includes(title))
        ) {
          pageSet.add(page.page);
        }
      }
    }
    for (const page of pageSet) {
      const list = rowsByPage.get(page);
      if (list) list.push(rowIndex);
      else rowsByPage.set(page, [rowIndex]);
    }
  });

  const candidatesByPage = new Map<number, PdfCandidate[]>();
  for (const candidate of candidates) {
    if (!isEligibleForAuto(candidate)) continue;
    const list = candidatesByPage.get(candidate.page);
    if (list) list.push(candidate);
    else candidatesByPage.set(candidate.page, [candidate]);
  }

  const pageNumbers = [...rowsByPage.keys()].sort((a, b) => a - b);
  for (const pageNumber of pageNumbers) {
    const rowIndexes = rowsByPage.get(pageNumber) ?? [];
    const pageCandidates = (candidatesByPage.get(pageNumber) ?? [])
      .filter((candidate) => !assigned.has(candidate.entryId))
      .sort((left, right) =>
        compareReadingOrder(boxOfCandidate(left), boxOfCandidate(right)),
      );
    if (rowIndexes.length === 0 || pageCandidates.length === 0) continue;

    if (rowIndexes.length === 1) {
      // Rule 3: one candidate on a one-row page is unambiguous. Several need
      // a caption-proximity winner at the same 1.5× margin, or none of them
      // is proven and the tray keeps them.
      const rowIndex = rowIndexes[0];
      if (pageCandidates.length === 1) {
        const [candidate] = pageCandidates;
        if (candidate === undefined) continue;
        if (assignments[rowIndex].length >= MAX_ARTWORK_PHOTOS) continue;
        assignments[rowIndex].push(candidate.entryId);
        assigned.add(candidate.entryId);
        continue;
      }

      const page = pages.get(pageNumber);
      const anchor = page === undefined ? null : anchorOf(rows[rowIndex], page);
      if (anchor === null) continue;
      const ranked = pageCandidates
        .map((candidate) => ({
          value: candidate,
          distance: distance(boxOfCandidate(candidate), anchor),
        }))
        .sort(byDistance);
      const winner = ranked[0];
      const runnerUp = ranked[1];
      if (winner === undefined || runnerUp === undefined) continue;
      if (winner.distance === runnerUp.distance) continue;
      if (winner.distance * MARGIN > runnerUp.distance) continue;
      if (assignments[rowIndex].length >= MAX_ARTWORK_PHOTOS) continue;
      assignments[rowIndex].push(winner.value.entryId);
      assigned.add(winner.value.entryId);
      continue;
    }

    // Rule 4: several rows share the page. Only rows with a caption anchor
    // can compete, and a single anchor is not enough for a margin.
    const page = pages.get(pageNumber);
    if (page === undefined) continue;
    const anchors = rowIndexes
      .map((rowIndex) => ({
        rowIndex,
        anchor: anchorOf(rows[rowIndex], page),
      }))
      .filter(
        (entry): entry is { rowIndex: number; anchor: Box } =>
          entry.anchor !== null,
      );
    if (anchors.length < 2) continue;

    // Each anchored row's nearest candidate, for the mutual half of the rule.
    const nearestByRow = new Map<number, PdfCandidate | null>();
    for (const { rowIndex, anchor } of anchors) {
      const ranked = pageCandidates
        .map((candidate) => ({
          value: candidate,
          distance: distance(boxOfCandidate(candidate), anchor),
        }))
        .sort(byDistance);
      // A tie for this row's nearest candidate cannot prove ownership.
      nearestByRow.set(
        rowIndex,
        ranked.length === 0 ||
          (ranked.length > 1 && ranked[0].distance === ranked[1].distance)
          ? null
          : ranked[0].value,
      );
    }

    for (const candidate of pageCandidates) {
      if (assigned.has(candidate.entryId)) continue;
      const ranked = anchors
        .map(({ rowIndex, anchor }) => ({
          value: rowIndex,
          distance: distance(boxOfCandidate(candidate), anchor),
        }))
        .sort(byDistance);
      if (ranked.length < 2) continue;
      if (ranked[0].distance === ranked[1].distance) continue;
      if (ranked[0].distance * MARGIN > ranked[1].distance) continue;

      const winner = ranked[0].value;
      if (nearestByRow.get(winner)?.entryId !== candidate.entryId) continue;
      if (assignments[winner].length >= MAX_ARTWORK_PHOTOS) continue;
      assignments[winner].push(candidate.entryId);
      assigned.add(candidate.entryId);
    }
  }

  return assignments;
}
