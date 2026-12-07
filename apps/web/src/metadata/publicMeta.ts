import { artworkSlug, catalogueSlug, selectionSlug } from "@arcula/shared";

import type {
  PublicArtworkData,
  PublicCatalogueData,
  PublicState,
} from "@/components/catalogue/usePublicCatalogue";
import type {
  PublicSelectionArtworkData,
  PublicSelectionData,
  PublicSelectionState,
} from "@/components/catalogue/usePublicSelection";

import type { PageMeta } from "./PageHead";
import { pageTitle } from "./pageTitle";

const brandOnly = (): PageMeta => ({ title: null });

/** A document's own words, whitespace-collapsed; a blank is no description. */
const collapsed = (value: string | null | undefined): string | undefined => {
  const text = value?.replace(/\s+/g, " ").trim() ?? "";
  return text === "" ? undefined : text;
};

const cataloguePath = (name: string, id: string): string =>
  `/catalogue/${catalogueSlug(name, id)}`;

const artworkPath = (
  catalogueName: string,
  catalogueId: string,
  artworkTitle: string,
  artworkId: string,
): string =>
  `${cataloguePath(catalogueName, catalogueId)}/artwork/${artworkSlug(
    artworkTitle,
    artworkId,
  )}`;

const selectionPath = (name: string, id: string): string =>
  `/selection/${selectionSlug(name, id)}`;

/**
 * Compose a ready page's metadata, but only when the page has a title to name.
 *
 * A document whose name is blank contributes nothing (per the contract), and a
 * `null` title means the head renders the brand with no description or Open
 * Graph set; this keeps that invariant in one place.
 */
const readyMeta = (
  title: string | null,
  description: string | undefined,
  og: PageMeta["og"],
): PageMeta => {
  if (title === null) {
    return brandOnly();
  }
  return {
    title,
    ...(description === undefined ? {} : { description }),
    ...(og === undefined ? {} : { og }),
  };
};

/**
 * The head a public Catalogue page renders.
 *
 * Ready carries the Catalogue's own name, whitespace-collapsed description and
 * a `website` URL at its canonical address. A lock names the Catalogue because
 * the lock screen already does; a private, missing or failed read names nothing
 * — the name is not server-side, and a page that cannot be shown is not
 * published.
 */
export const publicCatalogueMeta = (
  state: PublicState<PublicCatalogueData>,
): PageMeta => {
  if (state.status === "locked") {
    return { title: pageTitle(state.catalogueName) };
  }
  if (state.status !== "ready") {
    return brandOnly();
  }

  const { catalogue } = state.value;
  return readyMeta(
    pageTitle(catalogue.name),
    collapsed(catalogue.description),
    { type: "website", path: cataloguePath(catalogue.name, catalogue.id) },
  );
};

/**
 * The head a public Artwork page renders.
 *
 * The document is named by its title and its Catalogue, and its description is
 * the factual line — never the owner's notes, provenance, condition or money,
 * which are absent from the public projection anyway. The URL is an `article`
 * at the canonical Artwork path.
 */
export const publicArtworkMeta = (
  state: PublicState<PublicArtworkData>,
): PageMeta => {
  if (state.status === "locked") {
    // The Catalogue read is the gate; the work behind it has not been disclosed.
    return { title: pageTitle(state.catalogueName) };
  }
  if (state.status !== "ready") {
    return brandOnly();
  }

  const { catalogue, artwork } = state.value;
  const description = collapsed(
    `${artwork.title} by ${artwork.artistName} — from the catalogue ${catalogue.name}.`,
  );
  return readyMeta(pageTitle(artwork.title, catalogue.name), description, {
    type: "article",
    path: artworkPath(catalogue.name, catalogue.id, artwork.title, artwork.id),
  });
};

/** The head a public Selection page renders: its own name and description. */
export const publicSelectionMeta = (
  state: PublicSelectionState<PublicSelectionData>,
): PageMeta => {
  if (state.status === "locked") {
    return { title: pageTitle(state.selectionName) };
  }
  if (state.status !== "ready") {
    return brandOnly();
  }

  const { selection: document } = state.value;
  const { selection, catalogueName } = document;
  return readyMeta(
    pageTitle(selection.name, catalogueName),
    collapsed(selection.description),
    { type: "website", path: selectionPath(selection.name, selection.id) },
  );
};

/**
 * The head a public Selection-artwork page renders.
 *
 * The work is named with its Selection, not its Catalogue: the address and the
 * gate are the Selection's. The description says `selection` in running prose
 * and the URL is an `article` at the canonical Selection-artwork path.
 */
export const publicSelectionArtworkMeta = (
  state: PublicSelectionState<PublicSelectionArtworkData>,
): PageMeta => {
  if (state.status === "locked") {
    return { title: pageTitle(state.selectionName) };
  }
  if (state.status !== "ready") {
    return brandOnly();
  }

  const { selection: document, artwork } = state.value;
  const { selection } = document;
  const description = collapsed(
    `${artwork.title} by ${artwork.artistName} — from the selection ${selection.name}.`,
  );
  return readyMeta(pageTitle(artwork.title, selection.name), description, {
    type: "article",
    path: `${selectionPath(selection.name, selection.id)}/artwork/${artworkSlug(
      artwork.title,
      artwork.id,
    )}`,
  });
};
