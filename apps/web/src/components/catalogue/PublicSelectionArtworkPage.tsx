import React, { useEffect } from "react";
import {
  useLoaderData,
  useNavigate,
  useParams,
  useRevalidator,
} from "react-router-dom";

import LockScreen from "@/components/LockScreen";
import PageHead from "@/metadata/PageHead";
import { publicSelectionArtworkMeta } from "@/metadata/publicMeta";
import type { SelectionArtworkLoaderData } from "@/public/publicSelectionLoaders";
import SkinHost from "./SkinHost";
import PublicStateMessage from "./PublicStateMessage";
import { artworkSlug, parseId, selectionSlug } from "@arcula/shared";
import { selectionService } from "@/services/selectionService";

/**
 * One work under a Selection's own address.
 *
 * The same shell as the Catalogue's artwork page with a different document
 * behind it: the Selection supplies the subject, the credit line and the
 * presentation it inherits from its source Catalogue, and the works array is
 * the one work. Nothing here fetches the Selection's list — the single-work
 * load already refuses a work the Selection does not curate.
 *
 * **One not-found.** A work outside the Selection, a work deleted in its
 * Catalogue, a private Selection and a stamped one all answer the same 404, so
 * this page has one "not available" state and never confirms what is hidden. A
 * Protected Selection is the exception the lock screen handles, and its
 * challenge arrives from the Selection read — which necessarily runs first.
 *
 * The address is the Selection's, not the Catalogue's: both segments parse
 * independently (each carries its own `{slug}-{id}`) and both are canonicalised
 * in place, so a work's link here can never drift into a Catalogue route.
 */
const PublicSelectionArtworkPage: React.FC = () => {
  const { selectionId: selectionParam, artworkId: artworkParam } = useParams<{
    selectionId: string;
    artworkId: string;
  }>();
  // Both segments are parsed independently: the Selection and artwork parts of
  // a nested route each carry their own "{slug}-{id}". The Selection id is what
  // the lock screen's attempt names; the work is already in the loader data.
  const selectionId = parseId(selectionParam ?? "");
  const navigate = useNavigate();
  const revalidator = useRevalidator();

  const state = useLoaderData<SelectionArtworkLoaderData>();
  // Read once so the effect below and the render agree on the same object.
  const ready = state.status === "ready" ? state.value : null;

  useEffect(() => {
    if (!selectionParam || !artworkParam || !ready) {
      return;
    }
    const { selection, artwork } = ready;
    const canonicalSelection = selectionSlug(
      selection.selection.name,
      selection.selection.id,
    );
    const canonicalArtwork = artworkSlug(artwork.title, artwork.id);
    if (
      canonicalSelection === selectionParam &&
      canonicalArtwork === artworkParam
    ) {
      return;
    }
    void navigate(
      `/selection/${canonicalSelection}/artwork/${canonicalArtwork}`,
      { replace: true },
    );
  }, [ready, selectionParam, artworkParam, navigate]);

  // The head sits outside the status branches: a locked page names the
  // Selection, and every refusal names only the brand.
  const meta = publicSelectionArtworkMeta(state);

  let body: React.ReactNode;
  if (state.status === "locked") {
    // The same challenge as the Selection's page: a work's own link is not a
    // way around the Selection's lock. The attempt and the reload are this
    // page's; the screen only asks, and it names the Selection.
    body = (
      <LockScreen
        noun="selection"
        name={state.selectionName}
        onUnlock={async (password) => {
          await selectionService.unlockSelection(selectionId, password);
          await revalidator.revalidate();
        }}
      />
    );
  } else if (state.status !== "ready") {
    body = (
      <PublicStateMessage
        status={state.status}
        labels={{
          invalid: "That artwork link is not valid.",
          error: "Could not load this artwork. Try again.",
          private: "This selection is private.",
          notFound: "This artwork is not available.",
        }}
      />
    );
  } else {
    const { selection: selectionDocument, artwork } = state.value;
    const { selection, catalogueName, skin, skinOptions } = selectionDocument;
    const selectionPath = `/selection/${selectionSlug(
      selection.name,
      selection.id,
    )}`;

    body = (
      <SkinHost
        view="selection"
        subject={{
          name: selection.name,
          description: selection.description,
          catalogueName,
        }}
        artworks={[artwork]}
        selectionPath={selectionPath}
        artworkPath={(other) =>
          `${selectionPath}/artwork/${artworkSlug(other.title, other.id)}`
        }
        skin={skin}
        skinOptions={skinOptions}
      />
    );
  }

  return (
    <>
      <PageHead
        title={meta.title}
        description={meta.description}
        og={meta.og}
      />
      {body}
    </>
  );
};

export default PublicSelectionArtworkPage;
