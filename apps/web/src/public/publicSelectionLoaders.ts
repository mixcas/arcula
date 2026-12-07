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
 * ## #466
 *
 * The single-work route adds `loadSelectionArtwork` here: the same Selection
 * read first (its lock is the gate), then one work through
 * `selectionService.getArtwork(..., transport)` — never the works list.
 */

import { type LoaderFunctionArgs } from "react-router-dom";

import type { ApiTransport } from "@/appBootstrap";
import { selectionService } from "@/services/selectionService";
import { parseId } from "@arcula/shared";

import { projectPublicArtwork } from "./publicArtworkProjection";
import { respond, transportOf } from "./publicLoaders";
import {
  publicSelectionFailure,
  publicSelectionState,
  type PublicSelectionData,
  type SettledPublicSelectionState,
} from "./publicState";

export type SelectionLoaderData =
  SettledPublicSelectionState<PublicSelectionData>;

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
