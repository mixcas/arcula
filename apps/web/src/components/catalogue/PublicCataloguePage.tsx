import React, { useEffect } from "react";
import {
  useLoaderData,
  useNavigate,
  useParams,
  useRevalidator,
} from "react-router-dom";
import { Container, Text } from "@mantine/core";

import LockScreen from "@/components/LockScreen";
import PageHead from "@/metadata/PageHead";
import { publicCatalogueMeta } from "@/metadata/publicMeta";
import SkinHost from "./SkinHost";
import PublicStateMessage from "./PublicStateMessage";
import type { CatalogueLoaderData } from "@/public/publicLoaders";
import { artworkSlug, catalogueSlug, parseId } from "@arcula/shared";
import { catalogueService } from "@/services/catalogueService";

/**
 * The public view of a whole catalogue.
 *
 * A thin shell: load, decide, hand over. The layout, the type and the
 * interaction all belong to the catalogue's skin (see `SkinHost`), which is why
 * this file has no presentation of its own beyond the states where there is
 * nothing to present — and the lock screen, which is about the catalogue
 * rather than its presentation (ADR-0005).
 *
 * The canonical-URL rewrite below is the one behaviour that has to live here
 * rather than in a skin, because it is about the address rather than about the
 * catalogue's presentation — and it is deliberately gated on the catalogue
 * being published, because rewriting first would write a private catalogue's
 * name into the URL and the browser history while the body says it is private.
 */
const PublicCataloguePage: React.FC = () => {
  const { catalogueId: param } = useParams<{ catalogueId: string }>();
  // Routes carry "{slug}-{id}" but the API only ever knows the id.
  const catalogueId = parseId(param ?? "");
  const navigate = useNavigate();
  const revalidator = useRevalidator();

  const state = useLoaderData<CatalogueLoaderData>();
  // Read once so the effect below and the render agree on the same object.
  // `state.value` only changes identity when the load completes, so this is
  // stable across re-renders and safe as an effect dependency.
  const ready = state.status === "ready" ? state.value : null;

  useEffect(() => {
    if (!param || !ready) {
      return;
    }
    const { catalogue } = ready;
    if (catalogue.isPublic !== true) {
      return;
    }
    const canonical = catalogueSlug(catalogue.name, catalogue.id);
    if (canonical === param) {
      return;
    }
    void navigate(`/catalogue/${canonical}`, { replace: true });
  }, [param, ready, navigate]);

  // The head is outside the status branches on purpose: a private, missing or
  // failed read must still render the brand, and a locked one names the
  // Catalogue the lock screen names.
  const meta = publicCatalogueMeta(state);

  let body: React.ReactNode;
  if (state.status === "locked") {
    // App chrome, and the same loader on success: the catalogue read is still
    // the first thing requested, and the artwork list follows it. The attempt
    // is this page's — the screen itself calls nothing.
    body = (
      <LockScreen
        noun="catalogue"
        name={state.catalogueName}
        onUnlock={async (password) => {
          await catalogueService.unlockCatalogue(catalogueId, password);
          await revalidator.revalidate();
        }}
      />
    );
  } else if (state.status !== "ready") {
    body = <PublicStateMessage status={state.status} />;
  } else {
    const { catalogue, artworks } = state.value;

    if (artworks.length === 0) {
      // A skin with an empty stage and a title in the nav would look like a
      // loading failure. Saying so plainly is the kinder read, and it is what
      // this page has always done.
      body = (
        <Container size="xl" py="2rem">
          <Text>This catalogue has no artworks yet.</Text>
        </Container>
      );
    } else {
      const cataloguePath = `/catalogue/${catalogueSlug(
        catalogue.name,
        catalogue.id,
      )}`;

      body = (
        <SkinHost
          view="home"
          subject={{ name: catalogue.name, description: catalogue.description }}
          catalogue={catalogue}
          artworks={artworks}
          cataloguePath={cataloguePath}
          artworkPath={(artwork) =>
            `${cataloguePath}/artwork/${artworkSlug(artwork.title, artwork.id)}`
          }
        />
      );
    }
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

export default PublicCataloguePage;
