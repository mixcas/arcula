import React, { useEffect, useState } from "react";
import { Button, Group, Modal, Stack, Text } from "@mantine/core";
import { useMediaQuery } from "@mantine/hooks";
import type {
  Artwork,
  ArtworkFieldStates,
  PdfDocumentKind,
  PdfSettings,
  Timestamp,
} from "@arcula/shared";
import { PDF_SELECTION_SORTS } from "@arcula/shared";

import { PREVIEW_BOX_PX } from "../cataloguePdfPreflight";
import {
  preparePhotos,
  scheduledPhotos,
  type ConvertedPhoto,
} from "../photoPipeline";
import { loadFallbackFamilies } from "../fallbackFonts";
import {
  resolvePdfDocument,
  type ResolvedPdfDocument,
} from "../pdfDocumentResolver";
import PdfBuilderPanel, { type PdfBuilderPanelLabels } from "./PdfBuilderPanel";
import PdfBuilderPreview from "./PdfBuilderPreview";
import FieldsOption from "./options/FieldsOption";
import CatalogueNameOption from "./options/CatalogueNameOption";
import PageSetupOption from "./options/PageSetupOption";
import SortOption from "./options/SortOption";
import {
  samePdfSettings,
  usePdfBuilder,
  type PdfSettingsSaveResult,
} from "./usePdfBuilder";

/** Long enough to collect a slider's last tick, short enough to feel live. */
const PREVIEW_DEBOUNCE_MS = 250;

export interface PdfBuilderLabels extends PdfBuilderPanelLabels {
  empty: string;
}

export interface PdfBuilderProps {
  kind: PdfDocumentKind;
  /** The entity's name: the document title and the cover's heading. */
  name: string;
  /** The entity's description, printed by the cover. */
  description?: string;
  /** The source Catalogue's name, for a Selection that credits it. */
  catalogueName?: string;
  works: Artwork[];
  /** What the source Catalogue records, already resolved from its Kind. */
  sourceEnabled: ArtworkFieldStates;
  /** Whether the public PDF is reachable by anyone with the link. */
  isPublic: boolean;
  savedSettings: PdfSettings | null;
  savedUpdatedAt?: Timestamp;
  onSave: (settings: PdfSettings | null) => Promise<PdfSettingsSaveResult>;
  /** Copy this builder owns; the Catalogue and the Selection pass their own. */
  labels?: Partial<PdfBuilderLabels>;
}

const DEFAULT_LABELS: PdfBuilderLabels = {
  heading: "PDF settings",
  save: "Save",
  reset: "Reset",
  saved: (at) => `Saved at ${at}`,
  publicNote:
    "The public PDF uses the saved settings. Changes here reach the shared link only after you save.",
  empty: "There is nothing to print yet. The public PDF still prints its name.",
};

interface PreviewState {
  document: ResolvedPdfDocument;
  photoSources: ReadonlyMap<string, ConvertedPhoto>;
  fallbackFamilies: string[];
}

/**
 * The PDF builder every document composes: a draft beside its live preview.
 *
 * It takes the entity's loaded facts and a write callback, never a Catalogue
 * row, so the Selection builder is this component with different facts and
 * copy. The draft, Save, Reset and the guards are `usePdfBuilder`; the
 * options are groups in the panel; the preview is the one document component
 * at the preview photo rung.
 */
const PdfBuilder: React.FC<PdfBuilderProps> = ({
  kind,
  name,
  description,
  catalogueName,
  works,
  sourceEnabled,
  isPublic,
  savedSettings,
  savedUpdatedAt,
  onSave,
  labels: labelOverrides,
}) => {
  const labels = { ...DEFAULT_LABELS, ...labelOverrides };
  const {
    draft,
    savedAt,
    dirty,
    saving,
    error,
    updateDraft,
    reset,
    save,
    blocker,
  } = usePdfBuilder({ kind, savedSettings, savedUpdatedAt, onSave });

  const [preview, setPreview] = useState<PreviewState>(() => ({
    document: resolvePdfDocument({
      kind,
      title: name,
      description,
      catalogueName,
      works,
      sourceEnabled,
      settings: draft,
    }),
    photoSources: new Map(),
    fallbackFamilies: [],
  }));

  // The draft is previewed, not the saved value. Collapsing every change into
  // one delayed run is what keeps a rapid series of toggles from starting a
  // conversion per click; the document's geometry never changes with the rung.
  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      const document = resolvePdfDocument({
        kind,
        title: name,
        description,
        catalogueName,
        works,
        sourceEnabled,
        settings: draft,
      });
      void (async () => {
        try {
          const photoSources = await preparePreviewPhotos(document, controller);
          const fallbackFamilies = await loadFallbackFamilies(
            document.texts,
            controller.signal,
          );
          if (controller.signal.aborted) {
            return;
          }
          setPreview({ document, photoSources, fallbackFamilies });
        } catch (err) {
          if (controller.signal.aborted) {
            return;
          }
          console.error("the PDF preview failed", err);
          setPreview({
            document,
            photoSources: new Map(),
            fallbackFamilies: [],
          });
        }
      })();
    }, PREVIEW_DEBOUNCE_MS);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [draft, kind, name, description, catalogueName, works, sourceEnabled]);

  // A draft that has not reached the preview yet is the rendering state; no
  // second flag can disagree with what is on screen.
  const rendering = !samePdfSettings(preview.document.settings, draft);
  const pages = preview.document.pages;
  const empty = pages.length === 1 && pages[0].kind === "empty";

  const mobile = useMediaQuery("(max-width: 62em)");
  const panel = (
    <PdfBuilderPanel
      settings={draft}
      onChange={updateDraft}
      dirty={dirty}
      saving={saving}
      error={error}
      savedAt={savedAt}
      labels={labels}
      onSave={() => void save()}
      onReset={reset}
    >
      {kind === "selection" ? (
        <CatalogueNameOption settings={draft} onChange={updateDraft} />
      ) : null}
      <PageSetupOption settings={draft} onChange={updateDraft} />
      <FieldsOption
        settings={draft}
        onChange={updateDraft}
        sourceEnabled={sourceEnabled}
        isPublic={isPublic}
      />
      <SortOption
        settings={draft}
        onChange={updateDraft}
        sorts={kind === "selection" ? PDF_SELECTION_SORTS : undefined}
        labels={
          kind === "selection" ? { position: "Selection's order" } : undefined
        }
      />
    </PdfBuilderPanel>
  );
  const viewer = (
    <PdfBuilderPreview
      document={preview.document}
      photoSources={preview.photoSources}
      fallbackFamilies={preview.fallbackFamilies}
      rendering={rendering}
      empty={empty}
      emptyMessage={labels.empty}
    />
  );

  return (
    <>
      <Group
        align="flex-start"
        gap="lg"
        wrap="nowrap"
        style={{ flexDirection: mobile ? "column" : "row" }}
      >
        {mobile ? (
          <>
            {viewer}
            {panel}
          </>
        ) : (
          <>
            {panel}
            {viewer}
          </>
        )}
      </Group>

      <Modal
        opened={blocker.state === "blocked"}
        onClose={() => blocker.reset?.()}
        title="Leave without saving?"
        centered
      >
        <Stack gap="md">
          <Text>
            Your PDF settings changes are not saved. Leaving now loses them.
          </Text>
          <Group justify="flex-end">
            <Button variant="default" onClick={() => blocker.reset?.()}>
              Stay
            </Button>
            <Button color="red" onClick={() => blocker.proceed?.()}>
              Leave
            </Button>
          </Group>
        </Stack>
      </Modal>
    </>
  );
};

/** The preview rung: the same photos at half the print resolution. */
async function preparePreviewPhotos(
  document: ResolvedPdfDocument,
  controller: AbortController,
): Promise<Map<string, ConvertedPhoto>> {
  return await preparePhotos(scheduledPhotos(document.pages), {
    signal: controller.signal,
    box: PREVIEW_BOX_PX,
  });
}

export default PdfBuilder;
