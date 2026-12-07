/**
 * The public Selection-artwork address's data layer.
 *
 * This is the one Selection view still loaded in an effect: #465 moved the
 * Selection's own works page to a route loader, and #466 moves this single-work
 * page with its own `loadSelectionArtwork`. Until then the hook keeps the same
 * shape the loader uses — the Selection first, then the one work — so the
 * migration is a move, not a rewrite.
 *
 * ## Selection first, work second
 *
 * The two reads are sequential, and not for latency: the work is requested
 * only once the Selection is known to be readable by this caller. A private
 * Selection's name must never reach an unauthenticated client, and a Protected
 * one is the same shape: its read is refused until the reader holds the
 * Selection's grant, and the lock screen answers it by re-running this very
 * load with the cookie now set.
 *
 * The single-work route is tournament-shaped: it answers a work only when the
 * Selection curates it, and folds every refusal into one 404, so there is
 * nothing to prove client-side. The lock is still the Selection read's answer,
 * which is why it necessarily comes first.
 */

import { useCallback, useEffect, useState } from "react";

import { selectionService } from "@/services/selectionService";

import {
  publicSelectionArtworkState,
  publicSelectionFailure,
  type PublicSelectionArtworkData,
  type PublicSelectionState,
} from "@/public/publicState";

export interface PublicSelectionView<T> {
  state: PublicSelectionState<T>;
  /** Re-run the ordinary load — what the lock screen calls on success. */
  reload: () => void;
}

const loadSelectionArtwork = async (
  selectionId: string,
  artworkId: string,
): Promise<PublicSelectionState<PublicSelectionArtworkData>> => {
  const selection = await selectionService.getPublicSelection(selectionId);
  if (selection === null) {
    return { status: "notFound" };
  }
  return publicSelectionArtworkState(
    selection,
    await selectionService.getArtwork(selectionId, artworkId),
  );
};

/**
 * The public state of one work under a Selection's address.
 *
 * Only the Selection and the single work are fetched — not the works list.
 * Nothing on the artwork view needs a neighbour, and the single-work read's 404
 * already folds "not in this Selection" for the server to enforce.
 */
export const usePublicSelectionArtwork = (
  selectionId: string,
  artworkId: string,
): PublicSelectionView<PublicSelectionArtworkData> => {
  const [state, setState] = useState<
    PublicSelectionState<PublicSelectionArtworkData>
  >({ status: "loading" });
  const [attempt, setAttempt] = useState(0);

  const reload = useCallback(() => {
    setState({ status: "loading" });
    setAttempt((n) => n + 1);
  }, []);

  useEffect(() => {
    if (!selectionId || !artworkId) {
      return;
    }
    let cancelled = false;
    const apply = (next: PublicSelectionState<PublicSelectionArtworkData>) => {
      if (!cancelled) {
        setState(next);
      }
    };
    void loadSelectionArtwork(selectionId, artworkId).then(
      apply,
      (error: unknown) => {
        apply(publicSelectionFailure(error));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [selectionId, artworkId, attempt]);

  return {
    state: selectionId && artworkId ? state : { status: "invalid" },
    reload,
  };
};
