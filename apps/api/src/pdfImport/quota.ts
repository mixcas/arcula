// The 20-analyses-per-UTC-day quota.
//
// The spec backs the count with the `(userId, createdAt)` index on
// `pdf_imports` rather than widening `account_write_windows`' bucket CHECK,
// so "spent" is "jobs created today". That direction is deliberate: a job
// carried to analysis spends its slot, and one abandoned without analysis
// still spends it until its seven-day expiry — the quota protects the model,
// not the review.
//
// Pure clock arithmetic plus one query; the route calls it only on analyze,
// never on confirm or a retry.

import { and, count, eq, gte } from "drizzle-orm";
import { pdfImports as pdfImportsTable } from "@arcula/db";
import { DAILY_PDF_IMPORT_ANALYSES } from "@arcula/shared";
import { db } from "../db";
import { ApiError } from "../errors";

const DAY_MS = 86_400_000;

/** Midnight UTC of the day `now` falls in. */
export const utcDayStart = (now: Date): Date =>
  new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));

/** The instant the allowance resets: the next UTC midnight. */
export const nextUtcDayStart = (now: Date): Date =>
  new Date(utcDayStart(now).getTime() + DAY_MS);

/**
 * Count this account's jobs created today, and refuse a 21st analysis.
 *
 * The current job is one of the rows already (create inserted it), so the
 * cap allows a count of 20 and refuses 21 — the twentieth analysis is the
 * last one allowed, not the first refused.
 */
export async function claimPdfAnalysis(
  userId: string,
  now: Date = new Date(),
): Promise<void> {
  const [row] = await db
    .select({ spent: count() })
    .from(pdfImportsTable)
    .where(
      and(
        eq(pdfImportsTable.userId, userId),
        gte(pdfImportsTable.createdAt, utcDayStart(now)),
      ),
    );
  const spent = Number(row?.spent ?? 0);
  if (spent > DAILY_PDF_IMPORT_ANALYSES) {
    throw new ApiError(
      "rate-limited",
      `This account may start ${DAILY_PDF_IMPORT_ANALYSES} PDF imports in a day; the allowance resets at ${nextUtcDayStart(now).toISOString()}.`,
      {
        allowance: DAILY_PDF_IMPORT_ANALYSES,
        windowSeconds: DAY_MS / 1000,
        resetAt: nextUtcDayStart(now).toISOString(),
      },
    );
  }
}
