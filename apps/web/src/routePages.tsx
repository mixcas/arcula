// The heavy, lazily-loaded route components and their client-only boundaries.
// Kept apart from the route table so the table's module exports data rather
// than a mix of data and components: React Fast Refresh can then hot-swap the
// table without guessing what the module is.
//
// The PDF renderer and the pdf.js parser are browser-only. Their pages stay
// behind `React.lazy` and a `ClientOnly` boundary, so the server and the first
// client render show the loading fallback and neither package enters the
// server graph. The fallback renders the page head too, because the lazy page
// owns its own head once it mounts: the tab is never blank.

import React, { Suspense, type ReactNode } from "react";
import type { ContainerProps } from "@mantine/core";

import ManageLayout from "@/components/manage/layout/ManageLayout";
import ClientOnly from "@/components/ClientOnly";
import PageHead from "@/metadata/PageHead";
import PageLoader from "@/components/PageLoader";
import { pageTitle } from "@/metadata/pageTitle";
import CataloguePdfBar from "./components/pdf/CataloguePdfBar";
import { pdfBarView, selectionPdfBarView } from "./components/pdf/pdfBarView";

// The PDF renderer is a large separate chunk: only this route may import it,
// so no other page pays for React-PDF in the main bundle.
const CataloguePdfPage = React.lazy(
  () => import("./components/pdf/CataloguePdfPage"),
);
// The same renderer serves a Selection's export; this route is its own chunk
// entry so the public Selection pages never pay for React-PDF.
const SelectionPdfPage = React.lazy(
  () => import("./components/pdf/SelectionPdfPage"),
);
// The builder manages the saved settings and renders the draft in
// `<PDFViewer>`; it is a separate chunk for the same reason the viewers are,
// and the SSR build stubs it so React-PDF never enters the server graph.
const CataloguePdfBuilderPage = React.lazy(
  () => import("./components/pdf/builder/CataloguePdfBuilderPage"),
);
// The Selection builder is the same chunk boundary: it previews a Selection's
// draft beside the shared panel, and the SSR build stubs it too.
const SelectionPdfBuilderPage = React.lazy(
  () => import("./components/pdf/builder/SelectionPdfBuilderPage"),
);
// The PDF importer parses with pdf.js inside its own Web Worker, and the
// worker module is imported dynamically by the page. Lazily routing the page
// is the first half of that rule: no other route may import it.
const PdfImportPage = React.lazy(
  () => import("./components/manage/import/pdf/PdfImportPage"),
);

/**
 * The importer is a manage page, so it renders inside the authenticated
 * shell. The PDF viewers bring their own branded `ManageLayout`; the importer
 * does not, and without this wrapper the mounted page would replace the
 * fallback's frame with bare content.
 */
const PdfImportWithLayout: React.FC = () => (
  <ManageLayout containerProps={{ fluid: true }}>
    <PdfImportPage />
  </ManageLayout>
);

/**
 * What both halves of the boundary render until the viewer is in the browser.
 *
 * A viewer passes the bar its own page opens with, so the fallback wears the
 * viewer's chrome — never the manage nav bar's product name and profile — while
 * its chunk loads.
 */
const PdfFallback: React.FC<{
  containerProps?: ContainerProps;
  header?: ReactNode;
}> = ({ containerProps, header }) => (
  <ManageLayout containerProps={containerProps} header={header}>
    <div data-arcula-pdf-fallback>
      <PageLoader label="Loading PDF" />
    </div>
  </ManageLayout>
);

/** The loading bar's Cancel has no run to stop; the view never offers it. */
const noCancel = () => undefined;

interface PdfRouteProps {
  /** The title before the document has loaded; the page replaces it. */
  title: string;
  containerProps?: ContainerProps;
  /** The header the fallback shows; the loaded page brings its own. */
  header?: ReactNode;
  children: ReactNode;
}

/**
 * The server/first-render fallback and the client-only viewer, one boundary.
 *
 * The head is rendered on both sides of the boundary: the fallback names the
 * page before the viewer exists, and the loaded page installs the document's
 * own name. Only one of the two is mounted at a time, so there is never a
 * second `<title>`.
 */
const PdfRoute: React.FC<PdfRouteProps> = ({
  title,
  containerProps,
  header,
  children,
}) => {
  const fallback = (
    <>
      <PageHead title={title} />
      <PdfFallback containerProps={containerProps} header={header} />
    </>
  );

  return (
    <ClientOnly fallback={fallback}>
      <Suspense fallback={fallback}>{children}</Suspense>
    </ClientOnly>
  );
};

export const CataloguePdfRoute: React.FC = () => (
  <PdfRoute
    title={pageTitle("Catalogue PDF")!}
    containerProps={{ fluid: true }}
    header={
      <CataloguePdfBar
        view={pdfBarView({ status: "loading" }, { status: "idle" }, false)}
        onCancel={noCancel}
      />
    }
  >
    <CataloguePdfPage />
  </PdfRoute>
);

export const SelectionPdfRoute: React.FC = () => (
  <PdfRoute
    title={pageTitle("Selection PDF")!}
    containerProps={{ fluid: true }}
    header={
      <CataloguePdfBar
        view={selectionPdfBarView(
          { status: "loading" },
          { status: "idle" },
          false,
        )}
        onCancel={noCancel}
      />
    }
  >
    <SelectionPdfPage />
  </PdfRoute>
);

export const CataloguePdfBuilderRoute: React.FC = () => (
  <PdfRoute
    title={pageTitle("Catalogue PDF")!}
    containerProps={{ fluid: true }}
  >
    <CataloguePdfBuilderPage />
  </PdfRoute>
);

export const SelectionPdfBuilderRoute: React.FC = () => (
  <PdfRoute
    title={pageTitle("Selection PDF")!}
    containerProps={{ fluid: true }}
  >
    <SelectionPdfBuilderPage />
  </PdfRoute>
);

export const PdfImportRoute: React.FC = () => (
  <PdfRoute
    title={pageTitle("Import artworks from PDF")!}
    containerProps={{ fluid: true }}
  >
    <PdfImportWithLayout />
  </PdfRoute>
);
