import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Text } from "@mantine/core";
import { useLocation, useNavigate, useParams } from "react-router-dom";

import {
  catalogueSlug,
  parseId,
  resolveArtworkFields,
  type Artwork,
  type ArtworkFieldStates,
  type Catalogue,
  type PdfSettings,
} from "@arcula/shared";

import ManageLayout from "@/components/manage/layout/ManageLayout";
import PageHead from "@/metadata/PageHead";
import PageLoader from "@/components/PageLoader";
import { pageTitle } from "@/metadata/pageTitle";
import { artworkService } from "@/services/artworkService";
import { catalogueService } from "@/services/catalogueService";
import PdfBuilder from "./PdfBuilder";

/**
 * The Catalogue's PDF builder: the thin adapter over the shared builder.
 *
 * It owns the two reads — the Catalogue and its works — and the slug
 * canonicalisation, then hands the shared component the entity's facts and
 * the Catalogue-specific write and copy. The builder itself knows nothing
 * about a Catalogue row, which is what lets the Selection page reuse it.
 */
const CataloguePdfBuilderPage: React.FC = () => {
  const { catalogueId: param } = useParams<{ catalogueId: string }>();
  const catalogueId = parseId(param ?? "");
  const navigate = useNavigate();
  const location = useLocation();

  const [catalogue, setCatalogue] = useState<Catalogue | null>(null);
  const [works, setWorks] = useState<Artwork[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    if (!catalogueId) {
      return;
    }
    void (async () => {
      try {
        const read = await catalogueService.getCatalogue(catalogueId);
        if (cancelled) return;
        if (read === null) {
          setError("Catalogue not found");
          return;
        }
        // A member's read includes Drafts; the Catalogue plan filters them to
        // published, live works, which is the document a visitor receives.
        const readWorks =
          await artworkService.getCatalogueArtworks(catalogueId);
        if (cancelled) return;
        setCatalogue(read);
        setWorks(readWorks);
      } catch (err) {
        if (cancelled) return;
        console.error("could not load the catalogue PDF builder", err);
        setError("Could not load the catalogue");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [catalogueId]);

  // The address settles on the readable form, keeping the search, exactly as
  // the other manage pages do. `replace` makes Back return to wherever the
  // reader came from, not to the un-slugged address.
  useEffect(() => {
    if (!param || !catalogue) {
      return;
    }
    const canonical = catalogueSlug(catalogue.name, catalogue.id);
    if (param === canonical) {
      return;
    }
    void navigate(
      {
        pathname: `/manage/catalogue/${canonical}/pdf`,
        search: location.search,
      },
      { replace: true },
    );
  }, [param, catalogue, navigate, location.search]);

  const sourceEnabled = useMemo<ArtworkFieldStates>(
    () =>
      catalogue
        ? resolveArtworkFields(catalogue.kind, catalogue.artworkFields).enabled
        : ({} as ArtworkFieldStates),
    [catalogue],
  );

  const onSave = useCallback(
    (settings: PdfSettings | null) => {
      if (!catalogue) {
        throw new Error("the catalogue is not loaded");
      }
      return catalogueService.putPdfSettings(catalogue.id, settings);
    },
    [catalogue],
  );

  const head = <PageHead title={pageTitle("Catalogue PDF", catalogue?.name)} />;

  // The lazy page replaces the route's fallback, so it owns the manage shell
  // itself — the same fluid frame every other manage page renders in.
  const shell = (body: React.ReactNode) => (
    <>
      {head}
      <ManageLayout containerProps={{ fluid: true }}>{body}</ManageLayout>
    </>
  );

  if (!catalogueId) {
    return shell(<Text>Catalogue not found</Text>);
  }

  if (loading) {
    return shell(<PageLoader label="Loading catalogue" />);
  }

  if (error) {
    return shell(<Text c="red">{error}</Text>);
  }

  if (!catalogue) {
    return shell(<Text>Catalogue not found</Text>);
  }

  return shell(
    <PdfBuilder
      kind="catalogue"
      name={catalogue.name}
      description={catalogue.description}
      works={works}
      sourceEnabled={sourceEnabled}
      isPublic={catalogue.isPublic ?? false}
      savedSettings={catalogue.pdfSettings ?? null}
      onSave={onSave}
      labels={{
        empty:
          "This catalogue has no published artworks to print yet. The public PDF still prints its name.",
      }}
    />,
  );
};

export default CataloguePdfBuilderPage;
