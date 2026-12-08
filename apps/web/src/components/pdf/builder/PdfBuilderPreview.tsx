import React, { useMemo } from "react";
import { Alert, Stack, Text } from "@mantine/core";

import type { ResolvedPdfDocument } from "../pdfDocumentResolver";
import { CataloguePdf } from "../cataloguePdfDocument";
import type { ConvertedPhoto } from "../photoPipeline";
import PdfCanvasPreview from "./PdfCanvasPreview";
import { PDF_BUILDER_HEIGHT } from "./pdfBuilderHeight";

export interface PdfBuilderPreviewProps {
  document: ResolvedPdfDocument;
  photoSources: ReadonlyMap<string, ConvertedPhoto>;
  fallbackFamilies: string[];
  rendering: boolean;
  empty: boolean;
  emptyMessage: string;
}

/**
 * The live preview of the draft.
 *
 * It renders the same `CataloguePdf` the shared file does, with the same
 * resolved document data: only the photos are encoded at the preview rung, so
 * the document on screen is the document the public link prints. The page is
 * shown whole, one at a time, with its own pager.
 *
 * The element is memoised on the data it draws: a render that only toggles the
 * "Rendering…" label must not re-render the PDF.
 */
const PdfBuilderPreview: React.FC<PdfBuilderPreviewProps> = ({
  document,
  photoSources,
  fallbackFamilies,
  rendering,
  empty,
  emptyMessage,
}) => {
  const documentElement = useMemo(
    () => (
      <CataloguePdf
        title={document.title}
        catalogueName={document.catalogueName}
        cover={document.cover}
        pageSize={document.settings.pageSize}
        crop={document.settings.crop}
        pages={document.pages}
        fallbackFamilies={fallbackFamilies}
        photoSources={photoSources}
      />
    ),
    [document, photoSources, fallbackFamilies],
  );

  return (
    <Stack
      gap={0}
      data-testid="pdf-builder-viewer"
      style={{
        flex: 1,
        minWidth: 0,
        width: "100%",
        height: PDF_BUILDER_HEIGHT,
      }}
    >
      {empty ? (
        <Alert variant="light" color="gray" role="alert">
          {emptyMessage}
        </Alert>
      ) : null}

      <div
        data-testid="pdf-preview"
        data-cover={document.cover ? "on" : "off"}
        data-page-size={document.settings.pageSize}
        data-crop={document.settings.crop}
        data-sort={document.settings.sort}
        data-fields={document.fields.rows.join(" ")}
        data-catalogue-name={document.catalogueName ?? ""}
        style={{ flex: 1, minHeight: 0, position: "relative" }}
      >
        <PdfCanvasPreview documentElement={documentElement} />
        {rendering ? (
          <Text
            size="xs"
            c="dimmed"
            data-testid="pdf-rendering"
            style={{
              position: "absolute",
              top: 8,
              right: 8,
              padding: "2px 6px",
              borderRadius: 4,
              background: "var(--mantine-color-body)",
            }}
          >
            Rendering…
          </Text>
        ) : null}
      </div>
    </Stack>
  );
};

export default PdfBuilderPreview;
