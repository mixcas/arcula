/**
 * The stored PDF settings as the reads hand them out.
 *
 * A stored value is either valid whole or ignored whole: the contract's
 * validator fills absent keys from the defaults but refuses an unknown key, a
 * bad enum or a non-boolean field, and a column no write path could have
 * produced is a malformed row rather than a partially usable one. `undefined`
 * therefore means "nothing to emit"; the resolver reads an absent key as the
 * shipped defaults. This never throws — a bad column must not take down a
 * public page.
 *
 * No Hono type and no database: the serializer and both Selection reads share
 * this one rule.
 */

import {
  validatePdfSettings,
  type PdfDocumentKind,
  type PdfSettings,
} from "@arcula/shared";

export function parseStoredPdfSettings(
  value: unknown,
  kind: PdfDocumentKind,
): PdfSettings | undefined {
  const parsed = validatePdfSettings(value, kind);
  return parsed.ok && parsed.settings !== null ? parsed.settings : undefined;
}
