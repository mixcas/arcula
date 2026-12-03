// pdf.js's worker entry is a JavaScript module with no shipped declaration.
// Our own worker imports only `WorkerMessageHandler` from it and hands it to
// pdf.js through `globalThis.pdfjsWorker`, so that one export is the contract.

declare module "pdfjs-dist/build/pdf.worker.mjs" {
  export const WorkerMessageHandler: unknown;
}
