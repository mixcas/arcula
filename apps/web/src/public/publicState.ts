/**
 * The public views' shared states and pure folds.
 *
 * A public read ends in exactly one status, and the page renders it as a
 * switch. The decisions are pure functions over already-fetched values —
 * `publicCatalogueState`, `publicArtworkState`, `publicFailure` — so both the
 * server loader and the browser hook reach the same verdict from the same
 * answer, and the verdict is testable without a server.
 *
 * The sequencing that produces those answers lives in `publicLoaders.ts`; this
 * module deliberately knows nothing about transports, React or the router.
 */

import { ApiRequestError } from "@/services/api";
import type { Artwork, Catalogue } from "@arcula/shared";
import { z } from "zod";

import type { PublicArtwork } from "./publicArtworkProjection";

/** The only status a page ever renders. */
export type PublicStatus =
  "invalid" | "loading" | "error" | "private" | "locked" | "notFound" | "ready";

export type PublicState<T> =
  | { status: "ready"; value: T }
  | { status: "locked"; catalogueName?: string }
  | { status: Exclude<PublicStatus, "ready" | "locked" | "loading"> }
  | { status: "loading" };

/** A state a loader can return: a read has finished, so it is never loading. */
export type SettledPublicState<T> = Exclude<
  PublicState<T>,
  { status: "loading" }
>;

/** A read that ended without a document: the refusals and failures. */
export type PublicRefusal =
  | { status: "locked"; catalogueName?: string }
  | { status: Exclude<PublicStatus, "ready" | "locked" | "loading"> };

export interface PublicCatalogueData {
  catalogue: Catalogue;
  artworks: PublicArtwork[];
}

export interface PublicArtworkData {
  catalogue: Catalogue;
  artwork: PublicArtwork;
}

/**
 * What a `password-required` refusal carries: the name the lock screen puts on
 * screen. Parsed rather than read loosely, so a reshaped detail leaves the
 * screen with its generic line instead of the string "undefined".
 */
const lockDetails = z.object({ catalogueName: z.string().min(1) });

/**
 * A read that was refused, or that failed for any other reason.
 *
 * A 403 is the API doing its job, not a malfunction, so it gets its own state
 * rather than an error message. `password-required` is a **challenge**: the
 * catalogue is public and Protected, the reader holds no grant, and the lock
 * screen can pass it — so it names the catalogue and asks. A plain
 * `forbidden` is the refusal a private catalogue makes, and stays `private`.
 */
export const publicFailure = (error: unknown): PublicRefusal => {
  if (!(error instanceof ApiRequestError) || error.status !== 403) {
    return { status: "error" };
  }
  if (error.code !== "password-required") {
    return { status: "private" };
  }
  const details = lockDetails.safeParse(error.details);
  return details.success
    ? { status: "locked", catalogueName: details.data.catalogueName }
    : { status: "locked" };
};

/**
 * Fold a published-catalogue read into a state.
 *
 * `isPublic !== true` is the `private` state rather than `notFound`, for two
 * reasons. It is the honest description — a catalogue that is not published has
 * nothing to show a visitor — and it is where an owner previewing their *own*
 * private catalogue lands, since the API lets them read it. They are told it
 * is private, which is true, rather than shown a "not available" page for a
 * document that plainly exists.
 *
 * The ready branch only ever carries the projected works; `artworks` is null
 * only when the catalogue was not published, in which case the second read
 * never happened.
 */
export const publicCatalogueState = (
  catalogue: Catalogue | null,
  artworks: PublicArtwork[] | null,
): SettledPublicState<PublicCatalogueData> => {
  if (catalogue === null) {
    return { status: "notFound" };
  }
  if (catalogue.isPublic !== true) {
    return { status: "private" };
  }
  return {
    status: "ready",
    value: { catalogue, artworks: artworks ?? [] },
  };
};

/**
 * Fold a single-artwork read into a state.
 *
 * The parent check is not redundant. The API serves a public, un-deleted
 * artwork by its own id *whatever catalogue it is in* — deliberate, so an
 * owner can keep one work public inside a private catalogue — which means the
 * server cannot enforce "this work belongs to the catalogue in the address
 * bar". Without this comparison a public work would render on another
 * catalogue's URL.
 *
 * The artwork read has no `private` state: a refused read here means *this
 * artwork* is not public, not that the catalogue is, and the caller maps that
 * to `notFound` — which is the right thing to tell someone about a link to a
 * work that is not published.
 */
export const publicArtworkState = (
  catalogue: Catalogue | null,
  artwork: Artwork | null,
  catalogueId: string,
): SettledPublicState<PublicArtworkData> => {
  if (catalogue === null || artwork === null) {
    return { status: "notFound" };
  }
  if (catalogue.isPublic !== true) {
    return { status: "private" };
  }
  if (artwork.catalogueId !== catalogueId) {
    return { status: "notFound" };
  }
  return { status: "ready", value: { catalogue, artwork } };
};
