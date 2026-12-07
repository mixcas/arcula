/**
 * The public artwork view's browser hook.
 *
 * The artwork route has not moved to a loader yet (#464); this hook is its
 * current consumer of the shared `loadArtwork`. The loader-callable read lives
 * in `publicLoaders.ts`, so #464 replaces the effect with `useLoaderData`
 * without growing a second access path.
 */

import { useCallback, useEffect, useState } from "react";

import { browserTransport } from "@/services/api";

import { loadArtwork } from "@/public/publicLoaders";
import type { PublicArtworkData, PublicState } from "@/public/publicState";

export interface PublicView<T> {
  state: PublicState<T>;
  /** Re-run the ordinary load — what the lock screen calls on success. */
  reload: () => void;
}

/**
 * The public state of one artwork.
 *
 * Only the single work is fetched, not the catalogue's list. That saves a
 * round trip, and nothing on the artwork view needs a neighbour: it offers a
 * link back to the catalogue and nothing else.
 */
export const usePublicArtwork = (
  catalogueId: string,
  artworkId: string,
): PublicView<PublicArtworkData> => {
  const [state, setState] = useState<PublicState<PublicArtworkData>>({
    status: "loading",
  });
  const [attempt, setAttempt] = useState(0);
  // Back to `loading` here rather than in the effect: a reload a visitor asked
  // for is a state change they should see immediately.
  const reload = useCallback(() => {
    setState({ status: "loading" });
    setAttempt((n) => n + 1);
  }, []);

  useEffect(() => {
    if (!catalogueId || !artworkId) {
      return;
    }
    let cancelled = false;
    const apply = (next: PublicState<PublicArtworkData>) => {
      if (!cancelled) {
        setState(next);
      }
    };
    void loadArtwork(browserTransport, catalogueId, artworkId).then(apply);
    return () => {
      cancelled = true;
    };
  }, [catalogueId, artworkId, attempt]);

  return {
    state: catalogueId && artworkId ? state : { status: "invalid" },
    reload,
  };
};
