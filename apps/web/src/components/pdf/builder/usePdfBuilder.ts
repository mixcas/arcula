import { useCallback, useEffect, useState } from "react";
import { useBlocker } from "react-router-dom";

import {
  ARTWORK_FIELD_KEYS,
  defaultPdfSettings,
  isPdfMoneyField,
  resolvePdfSettings,
  type PdfDocumentKind,
  type PdfSettings,
  type Timestamp,
} from "@arcula/shared";

/** What a Save answers, and the two facts the builder keeps from it. */
export interface PdfSettingsSaveResult {
  pdfSettings: PdfSettings | null;
  updatedAt: Timestamp;
}

export interface UsePdfBuilderOptions {
  kind: PdfDocumentKind;
  /** The stored value the page read; null is an entity never configured. */
  savedSettings: PdfSettings | null;
  /** The stamp of that stored value, when the read carries one. */
  savedUpdatedAt?: Timestamp;
  /** The write. The builder owns the draft, the page owns the transport. */
  onSave: (settings: PdfSettings | null) => Promise<PdfSettingsSaveResult>;
}

/**
 * Whether two resolved settings are the same configuration.
 *
 * The draft is always a full `PdfSettings` (resolved from the saved value), so
 * comparing the empty field map, then the sparse choices, is enough; key order
 * is never part of the answer. A field's sparse entry is compared by the state
 * it resolves to — an absent non-money field is on, an absent money field is
 * off — so ticking a saved hide back on is a real change rather than two
 * absences that merely look alike.
 */
export function samePdfSettings(a: PdfSettings, b: PdfSettings): boolean {
  if (
    a.version !== b.version ||
    a.pageSize !== b.pageSize ||
    a.cover !== b.cover ||
    a.crop !== b.crop ||
    a.sort !== b.sort ||
    a.includeCatalogueName !== b.includeCatalogueName
  ) {
    return false;
  }
  return ARTWORK_FIELD_KEYS.every(
    (field) =>
      (a.fields[field] ?? !isPdfMoneyField(field)) ===
      (b.fields[field] ?? !isPdfMoneyField(field)),
  );
}

/**
 * The draft, Save, Reset and guard machinery both builders share.
 *
 * It is entity-agnostic on purpose: a Catalogue and a Selection differ in
 * their kind, their saved value and their write, never in how a draft becomes
 * dirty, how Reset returns to defaults, or when leaving is warned. The
 * Selection builder is a second composition of this hook, not a copy of it.
 */
export function usePdfBuilder({
  kind,
  savedSettings,
  savedUpdatedAt,
  onSave,
}: UsePdfBuilderOptions) {
  const [saved, setSaved] = useState(() =>
    resolvePdfSettings(kind, savedSettings),
  );
  const [draft, setDraft] = useState<PdfSettings>(saved);
  const [savedAt, setSavedAt] = useState<Timestamp | undefined>(savedUpdatedAt);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const dirty = !samePdfSettings(draft, saved);

  const updateDraft = useCallback((next: PdfSettings) => {
    setDraft(next);
    setError(null);
  }, []);

  const reset = useCallback(() => {
    setDraft(defaultPdfSettings(kind));
    setError(null);
  }, [kind]);

  const save = useCallback(async () => {
    if (saving || samePdfSettings(draft, saved)) {
      return;
    }
    setSaving(true);
    setError(null);
    try {
      // Reset is a null write: the column goes back to "never configured",
      // which is what keeps a later default change reaching an untouched PDF.
      // Any other draft is written whole.
      const payload = samePdfSettings(draft, defaultPdfSettings(kind))
        ? null
        : draft;
      const result = await onSave(payload);
      // The server's answer is the new baseline. Applying it to the draft too
      // keeps the two identical after a write that filled or normalised a key.
      const next = resolvePdfSettings(kind, result.pdfSettings);
      setSaved(next);
      setDraft(next);
      setSavedAt(result.updatedAt);
    } catch (err) {
      console.error("the PDF settings save failed", err);
      setError(
        "Could not save the PDF settings. Your changes are still here — try again.",
      );
    } finally {
      setSaving(false);
    }
  }, [draft, kind, onSave, saved, saving]);

  // The in-app guard. The app is a data router, which is the only shape React
  // Router's blocker supports; a clean draft blocks nothing, so a load or the
  // slug canonicalisation is never asked about.
  const blocker = useBlocker(dirty);

  // The tab-close guard. It is active only while there is something to lose,
  // which is what keeps an ordinary visit free of the browser's own prompt.
  useEffect(() => {
    if (!dirty) {
      return;
    }
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  return {
    draft,
    saved,
    savedAt,
    dirty,
    saving,
    error,
    updateDraft,
    reset,
    save,
    blocker,
  };
}
