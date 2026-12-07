/**
 * The configuration a Catalogue's or a Selection's PDF is printed with.
 *
 * Stored whole on the entity and nullable: `null` means "never configured" and
 * resolves to the shipped defaults at read time. Defaults, enum vocabularies,
 * validation and the field ceiling are the resolver's job, not this type's.
 */
import type { ArtworkFieldKey } from "./artworkFields";

export type PdfSettings = {
  version: 1;
  pageSize: "letter" | "a4";
  cover: boolean;
  crop: "contain" | "cover";
  // `position` is a Selection's curator order and is invalid for a Catalogue.
  sort: "artist-title" | "title" | "date-desc" | "date-asc" | "position";
  // Sparse by design: an absent key follows the resolver's default.
  fields: Partial<Record<ArtworkFieldKey, boolean>>;
};
