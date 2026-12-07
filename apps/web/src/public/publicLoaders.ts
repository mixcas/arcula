/**
 * The public routes' loader transport, sequencing and statuses.
 *
 * The reads are ordinary fetch-shaped calls, but the host supplies the
 * transport: the Lambda binds the in-process Hono app and the request's
 * cookies, development binds the API over HTTP, and the browser falls back to
 * `fetch`. A loader therefore never knows which host answered, and the API
 * package never enters the web bundle.
 *
 * The sequencing is the access rule, not an optimisation: the Catalogue is read
 * first, and its works are requested only once it is known to be public. A
 * private Catalogue's name and description cannot reach the client because the
 * denial happens before the second round trip exists.
 */

import { data, type LoaderFunctionArgs } from "react-router-dom";

import type { ApiTransport } from "@/appBootstrap";
import { browserTransport } from "@/services/api";
import { artworkService } from "@/services/artworkService";
import { catalogueService } from "@/services/catalogueService";
import { parseId } from "@arcula/shared";
import type { Artwork } from "@arcula/shared";

import { projectPublicArtwork } from "./publicArtworkProjection";
import {
  publicArtworkState,
  publicCatalogueState,
  publicFailure,
  type PublicArtworkData,
  type PublicCatalogueData,
  type PublicStatus,
  type SettledPublicState,
} from "./publicState";

export type CatalogueLoaderData = SettledPublicState<PublicCatalogueData>;
export type ArtworkLoaderData = SettledPublicState<PublicArtworkData>;

/** The status every settled public state (Catalogue or Selection) carries. */
type SettledStatus = Exclude<PublicStatus, "loading">;

/**
 * The status a settled public state answers.
 *
 * Ready is `200`; a private Catalogue and a locked one are `403`; a missing
 * document and an unparseable address are `404`. A read failure is `500`: the
 * contract does not name an error status, and pretending a broken read is
 * "not found" would tell a visitor a document does not exist when it may.
 *
 * The Selection uses the same map. Its private visitor is a `404` because the
 * API folds the refusal to not-found; the Selection's `private` state is
 * therefore only a shape the API does not currently produce.
 */
export const publicStatusOf = (state: { status: SettledStatus }): number => {
  switch (state.status) {
    case "ready":
      return 200;
    case "private":
    case "locked":
      return 403;
    case "notFound":
    case "invalid":
      return 404;
    case "error":
      return 500;
  }
};

/** Wrap a loader's state in React Router's response with its status. */
export const respond = <S extends { status: SettledStatus }>(state: S) =>
  data(state, { status: publicStatusOf(state) });

/**
 * The request's injected transport, or the browser's own fetch.
 *
 * The server host passes `{ transport }` as React Router's request context;
 * the browser router passes none, which is the one path that really is a
 * browser read.
 */
export const transportOf = (context: unknown): ApiTransport => {
  if (context !== null && typeof context === "object") {
    const candidate = (context as { transport?: unknown }).transport;
    if (typeof candidate === "function") {
      return candidate as ApiTransport;
    }
  }
  return browserTransport;
};

/** The published artworks of a catalogue, in the order the page shows them. */
const byTitle = (artworks: Artwork[]): Artwork[] =>
  [...artworks].sort((a, b) => a.title.localeCompare(b.title));

/**
 * Read a published catalogue and its public artworks.
 *
 * Sequential on purpose: the works are requested only once the catalogue is
 * known to be published, so a private catalogue's name and description never
 * reach an unauthenticated client. Every work is projected before it can enter
 * a state, and therefore before it enters the document or the browser.
 */
export const loadCatalogue = async (
  transport: ApiTransport,
  catalogueId: string,
): Promise<CatalogueLoaderData> => {
  try {
    const catalogue = await catalogueService.getCatalogue(
      catalogueId,
      transport,
    );
    if (catalogue === null) {
      return { status: "notFound" };
    }
    if (catalogue.isPublic !== true) {
      return { status: "private" };
    }
    // One list route for both callers: the session decides what it returns —
    // every live work for the owner, the public ones for a visitor.
    const artworks = await artworkService.getCatalogueArtworks(
      catalogueId,
      "",
      transport,
    );
    return publicCatalogueState(
      catalogue,
      byTitle(artworks).map(projectPublicArtwork),
    );
  } catch (error) {
    return publicFailure(error);
  }
};

/**
 * The Catalogue route's loader.
 *
 * The route carries `{slug}-{id}`; the API only ever knows the id. An empty
 * address is `invalid`/`404` rather than a read for an impossible document.
 */
export const catalogueLoader = async ({
  params,
  context,
}: LoaderFunctionArgs) => {
  const catalogueId = parseId(params.catalogueId ?? "");
  if (catalogueId === "") {
    return respond({ status: "invalid" });
  }
  return respond(await loadCatalogue(transportOf(context), catalogueId));
};

/**
 * Read one published artwork together with its published catalogue.
 *
 * The Catalogue is read first because it is the gate: a private or locked
 * Catalogue is refused before the work is requested, so its name and the work
 * behind it never reach the client. The work is projected before the state is
 * built, and therefore before it enters the document or the browser. The 404s
 * on the artwork read are the contract: for a visitor a private work, a deleted
 * work and an absent work all answer "not here", and the service folds that to
 * `null`.
 */
const loadArtwork = async (
  transport: ApiTransport,
  catalogueId: string,
  artworkId: string,
): Promise<SettledPublicState<PublicArtworkData>> => {
  try {
    const catalogue = await catalogueService.getCatalogue(
      catalogueId,
      transport,
    );
    if (catalogue === null) {
      return { status: "notFound" };
    }
    if (catalogue.isPublic !== true) {
      return { status: "private" };
    }
    const artwork = await artworkService.getArtwork(
      catalogueId,
      artworkId,
      transport,
    );
    return publicArtworkState(
      catalogue,
      artwork === null ? null : projectPublicArtwork(artwork),
      catalogueId,
    );
  } catch (error) {
    return publicFailure(error);
  }
};

/**
 * The Artwork route's loader.
 *
 * Both segments carry `{slug}-{id}`, and each is parsed independently: the API
 * only ever knows the two ids. An empty address is `invalid`/`404` rather than
 * a read for an impossible document.
 */
export const artworkLoader = async ({
  params,
  context,
}: LoaderFunctionArgs) => {
  const catalogueId = parseId(params.catalogueId ?? "");
  const artworkId = parseId(params.artworkId ?? "");
  if (catalogueId === "" || artworkId === "") {
    return respond({ status: "invalid" });
  }
  return respond(
    await loadArtwork(transportOf(context), catalogueId, artworkId),
  );
};
