/**
 * The configuration a Catalogue's or a Selection's PDF is printed with.
 *
 * Stored whole on the entity and nullable: `null` means "never configured" and
 * resolves to the shipped defaults at read time. This module owns the whole
 * contract — the enum vocabularies, the defaults, the validator and the field
 * ceiling — so the builder, the write route and the public reads cannot
 * disagree about what a stored value means.
 *
 * Pure by construction: no React, no database, no API. The one entity-shaped
 * question is which default sort applies, and the caller answers it by naming
 * the document kind.
 */

import { z } from "zod";

import {
  ARTWORK_FIELD_KEYS,
  type ArtworkFieldKey,
  type ArtworkFieldStates,
} from "./artworkFields";

/** The two documents a stored configuration can belong to. */
export type PdfDocumentKind = "catalogue" | "selection";

export type PdfSettings = {
  version: 1;
  pageSize: PdfPageSize;
  cover: boolean;
  crop: PdfCrop;
  // `position` is a Selection's curator order and is invalid for a Catalogue.
  sort: PdfSort;
  // A Selection-only option: credit the source Catalogue's name on the cover
  // and in every page header. A Catalogue always resolves it to false.
  includeCatalogueName: boolean;
  // Sparse by design: an absent key follows the resolver's default.
  fields: Partial<Record<ArtworkFieldKey, boolean>>;
};

export const PDF_SETTINGS_VERSION = 1;

export const PDF_PAGE_SIZES = ["letter", "a4"] as const;
export type PdfPageSize = (typeof PDF_PAGE_SIZES)[number];

export const PDF_CROPS = ["contain", "cover"] as const;
export type PdfCrop = (typeof PDF_CROPS)[number];

/** The four orders both documents share. */
export const PDF_CATALOGUE_SORTS = [
  "artist-title",
  "title",
  "date-desc",
  "date-asc",
] as const;

/** A Selection adds its stored curator order. */
export const PDF_SELECTION_SORTS = [
  ...PDF_CATALOGUE_SORTS,
  "position",
] as const;

export type PdfCatalogueSort = (typeof PDF_CATALOGUE_SORTS)[number];
export type PdfSelectionSort = (typeof PDF_SELECTION_SORTS)[number];
export type PdfSort = PdfCatalogueSort | PdfSelectionSort;

/**
 * Money is the only field whose default is off for a reason other than the
 * source Catalogue: a public PDF is forwardable, so a recorded value must be
 * printed on purpose. Acquisition date is not money, despite its name.
 */
export const PDF_MONEY_FIELDS = [
  "acquisitionPrice",
  "currentValue",
] as const satisfies readonly ArtworkFieldKey[];

export type PdfMoneyField = (typeof PDF_MONEY_FIELDS)[number];

const moneyFields: ReadonlySet<ArtworkFieldKey> = new Set(PDF_MONEY_FIELDS);

export const isPdfMoneyField = (field: ArtworkFieldKey): boolean =>
  moneyFields.has(field);

const defaultSortFor = (kind: PdfDocumentKind): PdfSort =>
  kind === "catalogue" ? "artist-title" : "position";

/**
 * The configuration an entity that never saved one prints with.
 *
 * `fields` is an empty sparse map rather than a snapshot of the source
 * Catalogue: the field ceiling is resolved at read time, so a later source
 * change reaches an untouched PDF.
 */
export function defaultPdfSettings(kind: PdfDocumentKind): PdfSettings {
  return {
    version: PDF_SETTINGS_VERSION,
    pageSize: "letter",
    cover: true,
    crop: "contain",
    sort: defaultSortFor(kind),
    includeCatalogueName: false,
    fields: {},
  };
}

const pdfFieldSettingsSchema = z
  .object(
    Object.fromEntries(
      ARTWORK_FIELD_KEYS.map((field) => [field, z.boolean().optional()]),
    ),
  )
  .strict();

/**
 * One stored shape per kind, because the sort vocabulary is not the same.
 * `.strict()` makes an unknown key a refusal rather than a silently dropped
 * write, and `.default()` turns an absent key into the shipped default.
 *
 * The defaults are read from `defaultPdfSettings(kind)`, so the fact lives
 * once: a changed default reaches the validator and the resolver together.
 */
function pdfSettingsSchema(kind: PdfDocumentKind) {
  const defaults = defaultPdfSettings(kind);
  return z
    .object({
      version: z.literal(PDF_SETTINGS_VERSION).default(defaults.version),
      pageSize: z.enum(PDF_PAGE_SIZES).default(defaults.pageSize),
      cover: z.boolean().default(defaults.cover),
      crop: z.enum(PDF_CROPS).default(defaults.crop),
      sort: z
        .enum(kind === "catalogue" ? PDF_CATALOGUE_SORTS : PDF_SELECTION_SORTS)
        .default(defaults.sort),
      includeCatalogueName: z.boolean().default(defaults.includeCatalogueName),
      fields: pdfFieldSettingsSchema.default(defaults.fields),
    })
    .strict();
}

export type PdfSettingsValidation =
  { ok: true; settings: PdfSettings | null } | { ok: false; issues: string[] };

/**
 * The one validator both the write route and the public reads use.
 *
 * `null` is valid and means "reset to defaults". An object is accepted with
 * absent keys filled from the defaults; anything else — an unknown key, an
 * invalid enum, a non-boolean field value, a field outside the registry — is
 * refused with the paths that failed. A `fields` entry for a field the source
 * Catalogue disables is **not** refused: it is preserved, and resolution
 * decides that it prints nothing until the source re-enables it.
 */
export function validatePdfSettings(
  value: unknown,
  kind: PdfDocumentKind,
): PdfSettingsValidation {
  if (value === null) {
    return { ok: true, settings: null };
  }

  const parsed = pdfSettingsSchema(kind).safeParse(value);
  if (!parsed.success) {
    return {
      ok: false,
      issues: parsed.error.issues.map((issue) =>
        issue.path.length > 0
          ? `${issue.path.join(".")}: ${issue.message}`
          : issue.message,
      ),
    };
  }

  return { ok: true, settings: parsed.data };
}

/**
 * The validator as a Zod schema, for the one read shape and the one request
 * body.
 *
 * It is a thin adapter over `validatePdfSettings`, never a second spelling of
 * the contract: a stored value on the wire and a browser's Save are accepted
 * and defaulted by exactly the same rules. `null` is valid (the reset), and an
 * object answers with absent keys filled from the defaults.
 */
export function pdfSettingsValueSchema(
  kind: PdfDocumentKind,
): z.ZodType<PdfSettings | null> {
  return z.unknown().transform((value, ctx) => {
    const result = validatePdfSettings(value, kind);
    if (!result.ok) {
      for (const issue of result.issues) {
        ctx.addIssue({ code: "custom", message: issue });
      }
      return z.NEVER;
    }
    return result.settings;
  });
}

/**
 * The full settings an entity prints with, from a value the validator accepted.
 *
 * The resolver fills absent keys from the defaults; it does not sanitise a
 * stored value. `validatePdfSettings` is the gate that decides validity, and a
 * malformed row is ignored wholesale rather than repaired here — so a Catalogue
 * never reaches this function carrying the Selection-only `position` order.
 */
export function resolvePdfSettings(
  kind: PdfDocumentKind,
  stored: PdfSettings | null | undefined,
): PdfSettings {
  const fallback = defaultPdfSettings(kind);

  return {
    version: stored?.version ?? fallback.version,
    pageSize: stored?.pageSize ?? fallback.pageSize,
    cover: stored?.cover ?? fallback.cover,
    crop: stored?.crop ?? fallback.crop,
    sort: stored?.sort ?? fallback.sort,
    // A Catalogue has no second name to credit; a stray stored `true` is
    // ignored rather than printed.
    includeCatalogueName:
      kind === "selection"
        ? (stored?.includeCatalogueName ?? fallback.includeCatalogueName)
        : false,
    fields: { ...stored?.fields },
  };
}

/**
 * The printed field set: the source Catalogue's resolved Artwork fields,
 * narrowed by the PDF's own sparse choices.
 *
 * `enabled[key] = sourceEnabled[key] && (settings.fields[key] ?? !isMoneyField(key))`
 *
 * This makes three invariants true by construction: a PDF cannot print a field
 * the source disables; a field the source enables later appears unless the PDF
 * explicitly hid it; and money is off unless explicitly enabled. A stored
 * `true` for a currently source-disabled field is kept in the settings and
 * simply resolves to hidden, so a later re-enable restores it.
 *
 * Title and Artist Name are not in `ARTWORK_FIELD_KEYS`: they always print and
 * are not togglable.
 */
export function resolvePdfFields(
  sourceEnabled: ArtworkFieldStates,
  settings: PdfSettings | null | undefined,
): ArtworkFieldStates {
  const enabled = {} as ArtworkFieldStates;
  for (const field of ARTWORK_FIELD_KEYS) {
    enabled[field] =
      sourceEnabled[field] &&
      (settings?.fields[field] ?? !isPdfMoneyField(field));
  }
  return enabled;
}
