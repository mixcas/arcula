/**
 * The public views' shared states and pure folds.
 *
 * A public read ends in exactly one status, and the page renders it as a
 * switch. The decisions are pure functions over already-fetched values —
 * `publicCatalogueState`, `publicArtworkState`, `publicFailure`, and the
 * Selection's own `publicSelectionState` / `publicSelectionArtworkState` /
 * `publicSelectionFailure` — so both the server loader and any browser caller
 * reach the same verdict from the same answer, and the verdict is testable
 * without a server.
 *
 * The sequencing that produces those answers lives in `publicLoaders.ts` and
 * `publicSelectionLoaders.ts`; this module deliberately knows nothing about
 * transports, React or the router.
 */

import { ApiRequestError } from "@/services/api";
import type { Catalogue, SelectionPublicRead } from "@arcula/shared";
import { z } from "zod";

import type { PublicArtwork } from "./publicArtworkProjection";

/** The only status a page ever renders. */
export type PublicStatus =
  "invalid" | "loading" | "error" | "private" | "locked" | "notFound" | "ready";

/**
 * The shape both public documents share. The two views differ only in the noun
 * their lock screen names — the Catalogue's or the Selection's — so the union
 * is parameterised by that key instead of copied.
 */
type PublicStateFor<Name extends string, T> =
  | { status: "ready"; value: T }
  | ({ status: "locked" } & Partial<Record<Name, string>>)
  | { status: Exclude<PublicStatus, "ready" | "locked" | "loading"> }
  | { status: "loading" };

/** A Catalogue page's state; a lock names the Catalogue. */
export type PublicState<T> = PublicStateFor<"catalogueName", T>;

/** A state a loader can return: a read has finished, so it is never loading. */
export type SettledPublicState<T> = Exclude<
  PublicState<T>,
  { status: "loading" }
>;

/** The states a read can end in without a document: refusals and failures. */
type PublicRefusalFor<Name extends string> =
  | ({ status: "locked" } & Partial<Record<Name, string>>)
  | { status: Exclude<PublicStatus, "ready" | "locked" | "loading"> };

/** A Catalogue read that ended without a document. */
export type PublicRefusal = PublicRefusalFor<"catalogueName">;

export interface PublicCatalogueData {
  catalogue: Catalogue;
  artworks: PublicArtwork[];
}

export interface PublicArtworkData {
  catalogue: Catalogue;
  artwork: PublicArtwork;
}

/**
 * The Selection page's state: the same statuses as the Catalogue's, but a lock
 * names the Selection instead of the Catalogue.
 */
export type PublicSelectionState<T> = PublicStateFor<"selectionName", T>;

/** A Selection state a loader can return: a read has finished. */
export type SettledPublicSelectionState<T> = Exclude<
  PublicSelectionState<T>,
  { status: "loading" }
>;

/** A Selection read that ended without a document: the refusals and failures. */
export type PublicSelectionRefusal = PublicRefusalFor<"selectionName">;

export interface PublicSelectionData {
  /** The Selection document: its own name, description and presentation. */
  selection: SelectionPublicRead;
  /** Its works, in the curator's order, Drafts included, projected. */
  artworks: PublicArtwork[];
}

export interface PublicSelectionArtworkData {
  /** The Selection the work belongs to — the page's subject and credit line. */
  selection: SelectionPublicRead;
  /** The one work, already projected by its loader. */
  artwork: PublicArtwork;
}

/**
 * What a `password-required` refusal carries: the name the lock screen puts on
 * screen. Parsed rather than read loosely, so a reshaped detail leaves the
 * screen with its generic line instead of the string "undefined".
 */
const catalogueLockDetails = z.object({ catalogueName: z.string().min(1) });

/**
 * The decision both public failures share: a 403 is a refusal, except
 * `password-required`, which is a challenge the lock screen can pass. A
 * challenge returns the error itself so the caller parses its own noun
 * (`catalogueName` or `selectionName`).
 */
type RefusalDecision =
  ApiRequestError | { status: "private" } | { status: "error" };

const challengeOf = (error: unknown): RefusalDecision => {
  if (!(error instanceof ApiRequestError) || error.status !== 403) {
    return { status: "error" };
  }
  if (error.code !== "password-required") {
    return { status: "private" };
  }
  return error;
};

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
  const decision = challengeOf(error);
  if (!(decision instanceof ApiRequestError)) return decision;
  const details = catalogueLockDetails.safeParse(decision.details);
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
  artwork: PublicArtwork | null,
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

/**
 * What a Selection's `password-required` refusal carries: the name the lock
 * screen puts on screen. Parsed for the same reason as the Catalogue's.
 */
const selectionLockDetails = z.object({ selectionName: z.string().min(1) });

/**
 * A refused Selection read, or a failure that is not a refusal.
 *
 * A 403 is the API doing its job. `password-required` is a challenge the lock
 * screen can pass, and it names the Selection; a plain `forbidden` would be the
 * private state. **The API does not answer `forbidden` for a private Selection**
 * — it folds a private or hidden Selection into the same `404` a deleted one
 * gets, so the visitor sees `notFound` (see `loadSelection`). The `private`
 * branch stays for the shape's sake and for a future API that changes its mind;
 * it is not a licence to add a client-side `isPublic` gate.
 */
export const publicSelectionFailure = (
  error: unknown,
): PublicSelectionRefusal => {
  const decision = challengeOf(error);
  if (!(decision instanceof ApiRequestError)) return decision;
  const details = selectionLockDetails.safeParse(decision.details);
  return details.success
    ? { status: "locked", selectionName: details.data.selectionName }
    : { status: "locked" };
};

/**
 * Fold the public Selection read and its works into a state.
 *
 * A document is ready whatever its `isPublic` says: the API answers a private
 * Selection only to a member, and a member's preview should render the truth.
 * `null` is the one absence — missing, deleted, or hidden by the API — and it
 * is the visitor's not-found either way. The works are carried in the server's
 * order, already projected by the loader.
 */
export const publicSelectionState = (
  document: SelectionPublicRead | null,
  artworks: PublicArtwork[],
): SettledPublicSelectionState<PublicSelectionData> =>
  document === null
    ? { status: "notFound" }
    : { status: "ready", value: { selection: document, artworks } };

/**
 * Fold the Selection and one work into a state.
 *
 * There is no parenthood check to add: unlike the Catalogue's flat artwork
 * read, the Selection's single-work route refuses a work that is not curated.
 * Both `null`s are the same not-found, which is what keeps the address from
 * confirming what is hidden.
 */
export const publicSelectionArtworkState = (
  document: SelectionPublicRead | null,
  artwork: PublicArtwork | null,
): SettledPublicSelectionState<PublicSelectionArtworkData> =>
  document === null || artwork === null
    ? { status: "notFound" }
    : { status: "ready", value: { selection: document, artwork } };
