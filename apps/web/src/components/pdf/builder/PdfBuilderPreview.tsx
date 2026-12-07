import React from "react";
import { Alert, Group, Paper, Text } from "@mantine/core";
import { PDFViewer } from "@react-pdf/renderer";

import type { ResolvedPdfDocument } from "../pdfDocumentResolver";
import { CataloguePdf } from "../cataloguePdfDocument";
import type { ConvertedPhoto } from "../photoPipeline";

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
 * the layout on screen is the layout the public link prints. `<PDFViewer>` is
 * the browser-only half, which is why the page is a lazy route.
 */
const PdfBuilderPreview: React.FC<PdfBuilderPreviewProps> = ({
  document,
  photoSources,
  fallbackFamilies,
  rendering,
  empty,
  emptyMessage,
}) => (
  <Paper
    withBorder
    p="xs"
    data-testid="pdf-builder-viewer"
    style={{ flex: 1, minWidth: 0, width: "100%" }}
  >
    <Group justify="space-between" px="xs" py={4} wrap="nowrap">
      <Text size="sm" c="dimmed">
        Preview
      </Text>
      {rendering ? (
        <Text size="sm" c="dimmed" data-testid="pdf-rendering">
          Rendering…
        </Text>
      ) : null}
    </Group>

    {empty ? (
      <Alert variant="light" color="gray" mx="xs" mb="xs">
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
      style={{ height: "70vh", minHeight: 360 }}
    >
      <PDFViewer
        style={{ width: "100%", height: "100%", border: 0 }}
        showToolbar={false}
      >
        <CataloguePdf
          title={document.title}
          cover={document.cover}
          pageSize={document.settings.pageSize}
          crop={document.settings.crop}
          pages={document.pages}
          fallbackFamilies={fallbackFamilies}
          photoSources={photoSources}
        />
      </PDFViewer>
    </div>
  </Paper>
);

export default PdfBuilderPreview;
