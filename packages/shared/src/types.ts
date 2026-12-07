import type { ArtworkFieldDeviations } from "./artworkFields";
import type { PdfSettings } from "./pdfSettings";

// `Timestamp` is the wire shape the API serializer emits:
// `{ seconds, nanoseconds }`. The plain interface carries those two fields and
// nothing else — no methods for the client to ignore.
export interface Timestamp {
  seconds: number;
  nanoseconds: number;
}

// User type
export interface User {
  uid: string;
  email: string;
  name: string;
  catalogues: string[]; // Array of catalogue ids
}

// Catalogue type
export interface Catalogue {
  id: string;
  name: string;
  // What this catalogue is — chosen at creation and fixed, so a Portfolio
  // never turns into an Inventory under the works it holds (ADR-0010). The
  // surface's labels are derived from it.
  kind: CatalogueKind;
  userId: string; // Reference to the owner
  description?: string;
  isPublic?: boolean;
  artworks?: string[]; // Array of artwork IDs
  // What the viewer is to this catalogue, on the dashboard list only:
  // `owner` or `collaborator`. Absent on every other read — the anonymous
  // public list has no viewer to name, and the single read is not a list row.
  role?: CatalogueRole;
  // The owner's display name (falling back to email), on a shared row of the
  // dashboard list only. An owned row names nobody: you are the owner.
  ownerName?: string;
  // Whether a password is set, on a member read only. Derived from the hash's
  // presence at the serializer boundary; the hash itself never leaves the
  // server. Absent on every anonymous read.
  isPasswordProtected?: boolean;
  // Which skin renders this catalogue's public view. An unknown or absent id
  // falls back to DEFAULT_SKIN_ID — see apps/web/src/skins/registry.ts.
  //
  // Nothing ever queries on `skin`: it is read off a row already fetched by id
  // and defaulted at read time, so a catalogue that never set it simply
  // renders the default skin. A backfill would buy nothing.
  skin?: string;
  // The chosen skin's own option vocabulary, validated at read time against
  // that skin's `options` — an unknown key is dropped and a wrong type falls
  // back to the default, so a stale or hand-edited value cannot corrupt a
  // catalogue. Nothing outside the skin reads it.
  skinOptions?: Record<string, boolean | number | string>;
  // The Artwork fields this catalogue deviates on, as the sparse map the API
  // stores: an entry is a field the member decided, an absent key follows the
  // Kind's default. Null/absent means pure defaults. The wire carries the
  // deviations, not the resolved set, so a setting can tell "untouched" from
  // "chosen" without a second key; both sides resolve it through
  // `resolveArtworkFields`.
  artworkFields?: ArtworkFieldDeviations;
  // The stored PDF configuration, when the read carries it. Null means the
  // Catalogue was never configured and the resolver applies the defaults. The
  // public reads and the builder spread this slice, so it is optional here.
  pdfSettings?: PdfSettings | null;
  // Stamped by the web's catalogue service, not by callers.
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
}

// Selection type
//
// A curated, ordered subset of one Catalogue's works, with its own address and
// its own audience (ADR-0015). It references works rather than owning them, so
// it carries no skin, no media and nothing a work records: its presentation is
// the source Catalogue's.
export interface Selection {
  id: string;
  // The source Catalogue. The wire name is `catalogueId`; the physical column
  // stays `collectionId` (ADR-0010).
  catalogueId: string;
  name: string;
  description?: string;
  // Private unless the curator publishes. Independent of the source
  // Catalogue's own visibility.
  isPublic: boolean;
  // Whether a password is set, on a member read only. Derived from the hash's
  // presence at the serializer boundary; the hash itself never leaves the
  // server. Absent on every anonymous read.
  isPasswordProtected?: boolean;
  // The stored PDF configuration. Null means the Selection was never
  // configured; its fields still inherit from the source Catalogue, never from
  // that Catalogue's PDF.
  pdfSettings?: PdfSettings | null;
  // Stamped by the API's serializer, not by callers.
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
}

// The owner's choice for a work: `published` puts it in front of the
// catalogue's gate, `draft` keeps it inside. Absent on a document written
// before the field existed, and absent reads as `published`.
export type ArtworkStatus = "draft" | "published";

// A work's market state on a Portfolio or an Inventory: for sale, held for a
// buyer, sold, or placed with a gallery. Null means no market state — every
// Collection work, and every work written before the field existed.
export type ArtworkAvailability =
  "available" | "reserved" | "sold" | "on-consignment";

// What a catalogue is, which decides whose art it holds and why: a Portfolio
// is an artist's own work, a Collection is what a collector owns, an Inventory
// is what a gallery represents (ADR-0010). Fixed at creation; every artwork
// field stays valid on every kind, and the kind only shapes the surface.
export type CatalogueKind = "portfolio" | "collection" | "inventory";

// What an account is to a catalogue: the one whose `userId` it is, or one of
// its collaborators. Both read and write everything inside — a collaborator
// changes every setting, public/private included, and every work. Only access
// administration (invite, remove, transfer) is the owner's.
export type CatalogueRole = "owner" | "collaborator";

// Artwork type
//
// Only `title` and `artistName` are required; every other descriptive field is
// optional so an absent key can be distinguished from a set-but-empty value.
// `documents` and `photos` are always written — as [] when the artwork has
// none — so a reader never has to distinguish an absent field from an empty
// list, and catalogueId/userId are always supplied by the creating code path.
export interface Artwork {
  id: string;
  userId: string; // Reference to the owner
  title: string;
  serie?: string;
  artistName: string;
  dateOfCreation?: string;
  medium?: string;
  dimensions?: string;
  editions?: string;
  acquisitionDate?: string;
  // Money is stored as the string that was typed, not as a number. Nothing
  // does arithmetic on these yet, and keeping them textual avoids binary float
  // drift on values that are decimal by nature.
  acquisitionPrice?: string;
  placeOfOrigin?: string;
  provenance?: string;
  // Up to MAX_ARTWORK_DOCUMENTS. Never public: not in the public catalogue
  // page, not in the public artwork view, and served only to the owner —
  // media reads re-check visibility per request.
  documents: ArtworkDocument[];
  notes?: string;
  condition?: string;
  currentValue?: string;
  photos: ArtworkPhoto[]; // Ordered, up to MAX_ARTWORK_PHOTOS. Index 0 is the primary thumbnail
  catalogueId: string; // Reference to the parent catalogue
  // The owner's choice, and the only per-work field a visitor is gated on.
  // Absent on a document written before it existed, and read as `published`.
  status?: ArtworkStatus;
  // A market state on a Portfolio or an Inventory. Null (or absent on an old
  // document) means the work carries none — every Collection work. Every works
  // read emits the key because a visitor's public PDF prints the saved field
  // set; the public pages do not display it. Never a second gate: a published
  // work stays visible whatever this says.
  availability?: ArtworkAvailability | null;
  // Soft delete. `null` means live; a timestamp means deleted and the row is
  // kept (reversible). Stamped and cleared by artworkService only — the
  // Add/Edit form has no such field, so editing a deleted work leaves it
  // deleted. Every create path writes it explicitly as null: the list queries
  // filter on `deletedAt IS NULL`, so leaving it out would hide the work from
  // every list.
  deletedAt?: Timestamp | null;
  // Stamped by artworkService, not by callers.
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
}

// Fields shared by both kinds of "other document".
interface ArtworkDocumentBase {
  // An opaque, hyphen-free id, minted client-side. It appears in every
  // generated filename, which is what makes a document's objects findable and
  // safe to delete as a group.
  id: string;
  // The user's original filename, preserved. This field cares about it, unlike
  // photos, where it is only a label. Still metadata only — it is never used to
  // build a storage path, so no sanitization of it is needed anywhere.
  name: string;
  size: number;
  contentType: string;
  // The unmodified upload. For an image this is the archival source; the
  // variants beside it are display derivatives.
  original: { url: string; size: number; contentType: string };
}

// A non-image attachment (a PDF, today). No variants, no dimensions, no
// `order`: this list has no sequence and no primary thumbnail, so there is
// nothing for those fields to mean.
export interface ArtworkDocumentFile extends ArtworkDocumentBase {
  kind: "file";
}

// An image attached as a document. Structurally a photo minus `order`, which
// is what lets it reuse `photoUrl` and the preview modal — both of which are
// typed on the variants, not on the sequence.
export interface ArtworkDocumentImage extends ArtworkDocumentBase {
  kind: "image";
  width: number;
  height: number;
  variants: ImageVariant[];
}

// A discriminated union rather than one shape with optional fields: "does this
// have variants" decides both the tile and the open behaviour, and making them
// optional would mean re-checking the same condition at every call site.
export type ArtworkDocument = ArtworkDocumentFile | ArtworkDocumentImage;

// The standard image variants generated for every artwork photo.
//
// The keys are the contract: they name the objects the API writes under S3
// (`apps/api/src/media/keys.ts`) and the geometry each gets
// (`apps/api/src/media/variants.ts`), so adding a variant is a change to the
// API's table. This type is only the key space.
//
// Reads still go through `photoUrl`/`photoSrcSet` rather than indexing
// `variants` by key.
export type ImageVariantKey =
  "xxlarge" | "xlarge" | "square_lg" | "square_sm" | "large" | "medium";

// One generated derivative of an uploaded image.
//
// `contentType` is recorded per variant rather than assumed: the server's
// encoder picks the format (WebP today) and the client only ever displays
// what it was told.
export interface ImageVariant {
  key: ImageVariantKey;
  url: string; // The API media proxy path that serves this object
  width: number; // Actual encoded pixels, not the nominal target
  height: number;
  size: number; // Bytes
  contentType: string;
}

// An image attached to an artwork.
//
// `order` is the explicit sequence; index 0 is the primary thumbnail used
// across the app. It is kept consistent with the array position by
// `reindexPhotos` on every write — see packages/shared/src/artworkPhotos.ts for why the
// field and the array are not allowed to disagree.
export interface ArtworkPhoto {
  // An opaque, hyphen-free document id, minted client-side. It appears in
  // every generated filename, so it is what makes a photo's objects findable
  // and safe to delete as a group.
  id: string;
  order: number;
  // The user's original filename. Metadata only — it is never used to build a
  // storage path, so no sanitization of it is needed anywhere.
  name: string;
  size: number; // Original bytes
  contentType: string; // Source MIME type
  width: number; // Source pixel dimensions
  height: number;
  // The unmodified upload, kept alongside the variants. For a catalogue the
  // source is the archival record; the variants are display derivatives.
  original: { url: string; size: number; contentType: string };
  variants: ImageVariant[];
}
