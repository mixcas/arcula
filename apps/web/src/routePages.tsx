// The heavy, lazily-loaded route components. Kept apart from the route table so
// the table's module exports data rather than a mix of data and components:
// React Fast Refresh can then hot-swap the table without guessing what the
// module is.

import React from "react";

// The PDF renderer is a large separate chunk: only this route may import it,
// so no other page pays for React-PDF in the main bundle.
export const CataloguePdfPage = React.lazy(
  () => import("./components/pdf/CataloguePdfPage"),
);
// The same renderer serves a Selection's export; this route is its own chunk
// entry so the public Selection pages never pay for React-PDF.
export const SelectionPdfPage = React.lazy(
  () => import("./components/pdf/SelectionPdfPage"),
);
// The PDF importer parses with pdf.js inside its own Web Worker, and the
// worker module is imported dynamically by the page. Lazily routing the page
// is the first half of that rule: no other route may import it.
export const PdfImportPage = React.lazy(
  () => import("./components/manage/import/pdf/PdfImportPage"),
);
