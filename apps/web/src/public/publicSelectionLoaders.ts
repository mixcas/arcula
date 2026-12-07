/**
 * The public Selection route's loader: transport, sequencing and status.
 *
 * It is the Catalogue loader's shape with a different gate. The Selection is
 * read first, and its works only once it is known to be readable by this
 * caller, so a private Selection's name and description cannot reach an
 * unauthenticated client through a second round trip that never happens.
 *
 * ## The Selection decides, not its source Catalogue
 *
 * There is no Catalogue read here and no `isPublic` check on the Selection.
 * The API's public Selection route already resolves the caller — a visitor gets
 * a public document, a member of the source Catalogue may preview a private
 * one — and this loader must not second-guess that verdict. In particular, a
 * private **Catalogue** may own a public Selection (ADR-0015); its visibility
 * never enters the Selection's gate.
 *
 * ## A private Selection is a visitor's 404, not 403
 *
 * The API deliberately folds a private or hidden Selection into the same
 * `not-found` a deleted one answers, so the address does not confirm the
 * document exists. The service turns that 404 into `null`, and this loader into
 * `notFound` (`404`). Only a `password-required` refusal stays a `403`, and it
 * names the Selection for the lock screen. The `private` state that
 * `publicSelectionFailure` can still produce is therefore not reachable from
 * the API today; it is kept as the union's shape, never as a client-side gate.
 *
 * Among the public routes it serves two addresses: the Selection's own page
 * (`loadSelection`) and one work under it (`loadSelectionArtwork`). Both read
 * the Selection first, because its lock is the gate; only then does the page's
 * content follow — the works list, or the one work through
 * `selectionService.getArtwork(..., transport)`.
 */

import { type LoaderFunctionArgs } from "react-router-dom";

import type { ApiTransport } from "@/appBootstrap";
import { selectionService } from "@/services/selectionService";
import { parseId } from "@arcula/shared";

import { projectPublicArtwork } from "./publicArtworkProjection";
import { respond, transportOf } from "./publicLoaders";
import {
  publicSelectionArtworkState,
  publicSelectionFailure,
  publicSelectionState,
  type PublicSelectionArtworkData,
  type PublicSelectionData,
  type SettledPublicSelectionState,
} from "./publicState";

export type SelectionLoaderData =
  SettledPublicSelectionState<PublicSelectionData>;
export type SelectionArtworkLoaderData =
  SettledPublicSelectionState<PublicSelectionArtworkData>;

/**
 * Read one Selection and its works for this caller.
 *
 * Sequential on purpose: the works are requested only after the Selection read
 * has answered with a document, so a refused Selection never issues the second
 * read. Every work is projected before it can enter a state, and therefore
 * before it enters the document or the browser. The order is the server's
 * (`position, artworkId`) and is not sorted here: the curator's order is the
 * content.
 */
export const loadSelection = async (
  transport: ApiTransport,
  selectionId: string,
): Promise<SelectionLoaderData> => {
  try {
    const selection = await selectionService.getPublicSelection(
      selectionId,
      transport,
    );
    if (selection === null) {
      return { status: "notFound" };
    }
    const artworks = await selectionService.getWorks(selectionId, transport);
    return publicSelectionState(selection, artworks.map(projectPublicArtwork));
  } catch (error) {
    return publicSelectionFailure(error);
  }
};

/**
 * Read the Selection and one work it curates for this caller.
 *
 * The same gate as `loadSelection`, with the single-work read behind it: the
 * Selection is read first because its lock is what stands in front of the work,
 * and a refused Selection never issues the second read. That read already folds
 * every refusal — a work outside the Selection, one deleted in its Catalogue, a
 * private or stamped Selection — into one 404, so there is no parenthood check
 * to add and the service's `null` is the visitor's not-found. The work is
 * projected before it can enter a state, and therefore before it enters the
 * document or the browser.
 */
export const loadSelectionArtwork = async (
  transport: ApiTransport,
  selectionId: string,
  artworkId: string,
): Promise<SelectionArtworkLoaderData> => {
  try {
    const selection = await selectionService.getPublicSelection(
      selectionId,
      transport,
    );
    if (selection === null) {
      return { status: "notFound" };
    }
    const artwork = await selectionService.getArtwork(
      selectionId,
      artworkId,
      transport,
    );
    return publicSelectionArtworkState(
      selection,
      artwork === null ? null : projectPublicArtwork(artwork),
    );
  } catch (error) {
    return publicSelectionFailure(error);
  }
};

/**
 * The Selection route's loader.
 *
 * The route carries `{slug}-{id}`; the API only ever knows the id. An empty
 * address is `invalid`/`404` rather than a read for an impossible document.
 */
export const selectionLoader = async ({
  params,
  context,
}: LoaderFunctionArgs) => {
  const selectionId = parseId(params.selectionId ?? "");
  if (selectionId === "") {
    return respond({ status: "invalid" });
  }
  return respond(await loadSelection(transportOf(context), selectionId));
};

/**
 * The Selection-artwork route's loader.
 *
 * Both segments carry `{slug}-{id}` and are parsed independently: the API only
 * ever knows the two ids. An empty address is `invalid`/`404` rather than a read
 * for an impossible document.
 */
export const selectionArtworkLoader = async ({
  params,
  context,
}: LoaderFunctionArgs) => {
  const selectionId = parseId(params.selectionId ?? "");
  const artworkId = parseId(params.artworkId ?? "");
  if (selectionId === "" || artworkId === "") {
    return respond({ status: "invalid" });
  }
  return respond(
    await loadSelectionArtwork(transportOf(context), selectionId, artworkId),
  );
};
