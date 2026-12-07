/**
 * The one whole-object PDF settings write both routes share.
 *
 * A Catalogue's and a Selection's write are the same contract — replace the
 * nullable column and stamp `updatedAt` — and differ only in the table. The
 * route keeps the membership verdict, the body parse and the envelope; this
 * core takes an id and the validated value and answers the row's new state.
 *
 * No Hono type lives here: the route owns the wire and the status code.
 */

import { eq } from "drizzle-orm";
import {
  catalogues as cataloguesTable,
  selections as selectionsTable,
} from "@arcula/db";
import type { PdfDocumentKind, PdfSettings, Timestamp } from "@arcula/shared";

import { db } from "./db";
import { wireTimestamp } from "./serialize";

/** The stored value — `null` after a reset — and the stamp it landed at. */
export interface PdfSettingsWriteResult {
  pdfSettings: PdfSettings | null;
  updatedAt: Timestamp;
}

export async function writePdfSettings(
  kind: PdfDocumentKind,
  entityId: string,
  settings: PdfSettings | null,
): Promise<PdfSettingsWriteResult> {
  const now = new Date();
  if (kind === "catalogue") {
    await db
      .update(cataloguesTable)
      .set({ pdfSettings: settings, updatedAt: now })
      .where(eq(cataloguesTable.id, entityId));
  } else {
    await db
      .update(selectionsTable)
      .set({ pdfSettings: settings, updatedAt: now })
      .where(eq(selectionsTable.id, entityId));
  }
  return { pdfSettings: settings, updatedAt: wireTimestamp(now) };
}
