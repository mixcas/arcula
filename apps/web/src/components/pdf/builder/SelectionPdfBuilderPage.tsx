import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Text } from "@mantine/core";
import { useLocation, useNavigate, useParams } from "react-router-dom";

import {
  catalogueSlug,
  parseId,
  resolveArtworkFields,
  selectionSlug,
  type Artwork,
  type ArtworkFieldStates,
  type Catalogue,
  type PdfSettings,
  type Selection,
} from "@arcula/shared";

import ManageLayout from "@/components/manage/layout/ManageLayout";
import PageHead from "@/metadata/PageHead";
import PageLoader from "@/components/PageLoader";
import { pageTitle } from "@/metadata/pageTitle";
import { catalogueService } from "@/services/catalogueService";
import { selectionService } from "@/services/selectionService";
import PdfBuilder from "./PdfBuilder";

/**
 * The Selection's PDF builder: the thin adapter over the shared builder.
 *
 * It mirrors the Catalogue's adapter with three Selection facts: the source
 * Catalogue supplies the Kind and the Artwork-field ceiling, the Selection
 * supplies its own name, description, visibility and saved settings, and its
 * works are read at the Selection's own ordered address so Drafts are
 * included. The write is the Selection's, never the Catalogue's: a VIP
 * document can print prices its Catalogue PDF hides.
 */
const SelectionPdfBuilderPage: React.FC = () => {
  const { catalogueId: catalogueParam, selectionId: selectionParam } =
    useParams<{ catalogueId: string; selectionId: string }>();
  const catalogueId = parseId(catalogueParam ?? "");
  const selectionId = parseId(selectionParam ?? "");
  const navigate = useNavigate();
  const location = useLocation();

  const [catalogue, setCatalogue] = useState<Catalogue | null>(null);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [works, setWorks] = useState<Artwork[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    if (!catalogueId || !selectionId) {
      return;
    }
    void (async () => {
      try {
        const readCatalogue = await catalogueService.getCatalogue(catalogueId);
        if (cancelled) return;
        if (readCatalogue === null) {
          setError("Catalogue not found");
          return;
        }
        const readSelection = await selectionService.get(
          catalogueId,
          selectionId,
        );
        if (cancelled) return;
        if (readSelection === null) {
          setError("Selection not found");
          return;
        }
        // Curator order, Drafts included: the Selection shows them on purpose.
        const readWorks = await selectionService.getWorks(selectionId);
        if (cancelled) return;
        setCatalogue(readCatalogue);
        setSelection(readSelection);
        setWorks(readWorks);
      } catch (err) {
        if (cancelled) return;
        console.error("could not load the selection PDF builder", err);
        setError("Could not load the selection");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [catalogueId, selectionId]);

  // Both segments settle on the readable form, keeping the search, exactly as
  // the Selection's manage page does. `replace` makes Back return to wherever
  // the reader came from, not to the un-slugged address.
  useEffect(() => {
    if (!catalogueParam || !selectionParam || !catalogue || !selection) {
      return;
    }
    const canonicalCatalogue = catalogueSlug(catalogue.name, catalogue.id);
    const canonicalSelection = selectionSlug(selection.name, selection.id);
    if (
      catalogueParam === canonicalCatalogue &&
      selectionParam === canonicalSelection
    ) {
      return;
    }
    void navigate(
      {
        pathname: `/manage/catalogue/${canonicalCatalogue}/selection/${canonicalSelection}/pdf`,
        search: location.search,
      },
      { replace: true },
    );
  }, [
    catalogueParam,
    selectionParam,
    catalogue,
    selection,
    navigate,
    location.search,
  ]);

  const sourceEnabled = useMemo<ArtworkFieldStates>(
    () =>
      catalogue
        ? resolveArtworkFields(catalogue.kind, catalogue.artworkFields).enabled
        : ({} as ArtworkFieldStates),
    [catalogue],
  );

  const onSave = useCallback(
    (settings: PdfSettings | null) => {
      if (!catalogue || !selection) {
        throw new Error("the selection is not loaded");
      }
      return selectionService.putPdfSettings(
        catalogue.id,
        selection.id,
        settings,
      );
    },
    [catalogue, selection],
  );

  const head = <PageHead title={pageTitle("Selection PDF", selection?.name)} />;

  // The lazy page replaces the route's fallback, so it owns the manage shell
  // itself — the same fluid frame every other manage page renders in.
  const shell = (body: React.ReactNode) => (
    <>
      {head}
      <ManageLayout containerProps={{ fluid: true }}>{body}</ManageLayout>
    </>
  );

  if (!catalogueId || !selectionId) {
    return shell(<Text>Selection not found</Text>);
  }

  if (loading) {
    return shell(<PageLoader label="Loading selection" />);
  }

  if (error) {
    return shell(<Text c="red">{error}</Text>);
  }

  if (!catalogue || !selection) {
    return shell(<Text>Selection not found</Text>);
  }

  return shell(
    <PdfBuilder
      kind="selection"
      name={selection.name}
      description={selection.description}
      catalogueName={catalogue.name}
      works={works}
      sourceEnabled={sourceEnabled}
      isPublic={selection.isPublic ?? false}
      savedSettings={selection.pdfSettings ?? null}
      onSave={onSave}
      labels={{
        empty:
          "This selection has no works to print yet. The public PDF still prints its name.",
      }}
    />,
  );
};

export default SelectionPdfBuilderPage;
