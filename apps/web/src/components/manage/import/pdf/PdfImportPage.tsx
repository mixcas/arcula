import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Alert, Button, Group, Loader, Stepper, Text } from "@mantine/core";
import { useNavigate, useParams } from "react-router-dom";
import {
  MINTED_ID_RE,
  enabledImportFields,
  catalogueSlug,
  parseId,
  resolveArtworkFields,
  MAX_PDF_IMPORT_PAGES,
  type Catalogue,
  type ImportFieldKey,
  type PdfImportRead,
  type PdfImportRow,
} from "@arcula/shared";
import { catalogueService } from "@/services/catalogueService";
import { pdfImportService } from "@/services/pdfImportService";
import { ApiRequestError } from "@/services/api";
import { PdfExtractError } from "./pdfProtocol";
import type { PdfExtractionProgress } from "./pdfExtractClient";
import { pdfFileRefusal } from "./pdfLimits";
import {
  attachPdfIssues,
  movePdfPhoto,
  newPdfRow,
  removePdfPhoto,
  reorderPdfPhoto,
  reviewPhotoCatalog,
  type PdfPhotoMoveStatus,
  type PdfReviewRow,
} from "./pdfRowModel";
import { candidatePreviewUrl } from "./photos/photoPreview";
import PdfFileStep from "./steps/PdfFileStep";
import PdfReadStep, { type PdfReadPhase } from "./steps/PdfReadStep";
import PdfReviewStep from "./steps/PdfReviewStep";
import PdfImportStep from "./steps/PdfImportStep";

/** How often the read step asks the job which chunk is being read. */
const POLL_INTERVAL_MS = 250;

const readErrorMessage = (error: unknown): string => {
  if (error instanceof PdfExtractError) {
    if (error.code === "too-many-pages") {
      return `This PDF has ${error.pageCount ?? "more than " + MAX_PDF_IMPORT_PAGES} pages. Imports are limited to ${MAX_PDF_IMPORT_PAGES} pages. Nothing was uploaded.`;
    }
    return "The document could not be read. Nothing was uploaded — choose the file again.";
  }
  if (error instanceof ApiRequestError) {
    return `${error.message} Nothing was uploaded.`;
  }
  return "The import could not be started. Nothing was uploaded — try again.";
};

/**
 * The PDF bulk-import flow for a catalogue, at
 * `/manage/catalogue/:catalogueId/import/pdf[/:jobId]`.
 *
 * Four stages, like the CSV import: choose the file, read it, review the rows,
 * confirm. The difference is where the state lives — the browser reads the PDF
 * itself and never uploads it, while the job row is server state, so once a job
 * exists its id is kept in the address and a refresh can resume the read or
 * the review. The stepper header only moves backwards; `advance` is the one
 * forward move.
 */
const PdfImportPage: React.FC = () => {
  const { catalogueId: param, jobId: rawJobId } = useParams<{
    catalogueId: string;
    jobId?: string;
  }>();
  const catalogueId = parseId(param ?? "");
  const jobId =
    rawJobId !== undefined && MINTED_ID_RE.test(rawJobId) ? rawJobId : null;
  const navigate = useNavigate();

  const [catalogue, setCatalogue] = useState<Catalogue | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Step 1 — the file, held in memory for this tab's lifetime.
  const [file, setFile] = useState<File | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);

  // Step 2 — extraction and server analysis.
  const [readPhase, setReadPhase] = useState<PdfReadPhase>("extracting");
  const [extraction, setExtraction] = useState<PdfExtractionProgress | null>(
    null,
  );
  const [readError, setReadError] = useState<string | null>(null);
  const [job, setJob] = useState<PdfImportRead | null>(null);
  /** The staged `square_sm` preview for each candidate, this session only. */
  const [candidatePreviews, setCandidatePreviews] = useState<
    Record<string, string>
  >({});
  const [droppedCandidateCount, setDroppedCandidateCount] = useState(0);

  // Step 3 — the editable rows.
  const [rows, setRows] = useState<PdfImportRow[]>([]);
  const [selectedRowIds, setSelectedRowIds] = useState<Set<string>>(new Set());
  const [skippedFields, setSkippedFields] = useState<string[]>([]);
  const [retrying, setRetrying] = useState(false);
  const [retryError, setRetryError] = useState<string | null>(null);

  const [active, setActive] = useState(0);
  const [highestStepVisited, setHighestStepVisited] = useState(0);
  const [notFound, setNotFound] = useState(false);

  const readStartedRef = useRef(false);
  // The current stepper stage, for the async read to consult without reading a
  // ref during render. Only the forward move and Back update it.
  const stepRef = useRef(0);

  const handleStepClick = (step: number) => {
    if (step <= highestStepVisited && step < active) {
      stepRef.current = step;
      setActive(step);
    }
  };

  const advance = useCallback((step: number) => {
    stepRef.current = step;
    setActive(step);
    setHighestStepVisited((highest) => Math.max(highest, step));
  }, []);

  // --- catalogue load ------------------------------------------------------

  useEffect(() => {
    if (!catalogueId) return;
    const load = async () => {
      try {
        const loaded = await catalogueService.getCatalogue(catalogueId);
        if (!loaded) {
          setLoadError("Catalogue not found");
          return;
        }
        setCatalogue(loaded);
      } catch (error) {
        console.error("Error loading PDF import page:", error);
        setLoadError("Could not load the catalogue. Try again.");
      }
    };
    void load();
  }, [catalogueId]);

  const loadedName = catalogue?.name ?? null;

  const reviewFields = useMemo<ImportFieldKey[]>(() => {
    if (!catalogue) return [];
    const enabled = resolveArtworkFields(
      catalogue.kind,
      catalogue.artworkFields,
    ).enabled;
    return enabledImportFields(enabled).map((field) => field.key);
  }, [catalogue]);

  // --- a job named by the address ------------------------------------------

  const applyRows = useCallback((loaded: PdfImportRead) => {
    if (!loaded.result) return;
    setRows(loaded.result.rows);
    setSelectedRowIds(new Set(loaded.result.rows.map((row) => row.rowId)));
    setSkippedFields(loaded.result.skippedFields);
  }, []);

  // Only fetch a job the address names and this page does not already hold.
  // The create handler sets `job` and rewrites the address in the same turn,
  // so the new `:jobId` is not fetched again.
  useEffect(() => {
    if (!catalogueId || jobId === null || job?.id === jobId) return;
    let cancelled = false;
    const load = async () => {
      try {
        const loaded = await pdfImportService.get(catalogueId, jobId);
        if (cancelled) return;
        if (!loaded) {
          setNotFound(true);
          return;
        }
        setJob(loaded);
        if (loaded.status === "ready") {
          applyRows(loaded);
          advance(2);
        } else if (
          loaded.status === "confirming" ||
          loaded.status === "imported"
        ) {
          applyRows(loaded);
          advance(3);
        } else if (loaded.status === "failed") {
          setReadPhase("error");
          setReadError(
            loaded.error ??
              "The document could not be read. Nothing was imported.",
          );
          advance(1);
        } else if (loaded.status === "uploading") {
          // A create that never reached analyze leaves a job with no
          // transcript; there is nothing to resume in this slice.
          setReadPhase("error");
          setReadError(
            "This import has not started reading. Start a new import from the PDF.",
          );
          advance(1);
        } else {
          setReadPhase("analyzing");
          advance(1);
        }
      } catch (error) {
        console.error("Error loading PDF import:", error);
        if (cancelled) return;
        setNotFound(true);
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [catalogueId, jobId, job?.id, applyRows, advance]);

  // --- canonical address ----------------------------------------------------

  useEffect(() => {
    if (!param || loadedName === null || !catalogueId) return;
    const canonical = catalogueSlug(loadedName, catalogueId);
    const suffix = job === null ? "" : `/${job.id}`;
    const target = `/manage/catalogue/${canonical}/import/pdf${suffix}`;
    const current = `/manage/catalogue/${param}/import/pdf${
      rawJobId === undefined ? "" : `/${rawJobId}`
    }`;
    if (target === current) return;
    void navigate(target, { replace: true });
  }, [param, rawJobId, loadedName, catalogueId, job, navigate]);

  // --- server read progress -------------------------------------------------

  useEffect(() => {
    if (job === null || job.status !== "analyzing") return;
    let cancelled = false;
    const timer = setTimeout(() => {
      const poll = async () => {
        try {
          const current = await pdfImportService.get(catalogueId, job.id);
          if (cancelled) return;
          if (!current) {
            setNotFound(true);
            return;
          }
          setJob(current);
          if (current.status === "ready") {
            applyRows(current);
            if (retrying) {
              setRetrying(false);
              setRetryError(null);
              return;
            }
            advance(2);
          } else if (current.status === "failed") {
            if (retrying) {
              setRetrying(false);
              setRetryError(
                "The pages could not be retried. The reviewed rows are unchanged — try again.",
              );
              return;
            }
            setReadPhase("error");
            setReadError(
              current.error ??
                "The document could not be read. Nothing was imported.",
            );
          }
        } catch (error) {
          console.error("Could not read PDF import progress:", error);
          if (cancelled) return;
          if (retrying) {
            setRetrying(false);
            setRetryError(
              "Could not read the retry's progress. The reviewed rows are unchanged — reopen this import to check.",
            );
            return;
          }
          setReadPhase("error");
          setReadError(
            "Could not read the import progress. Nothing was imported — try again.",
          );
        }
      };
      void poll();
    }, POLL_INTERVAL_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [job, catalogueId, applyRows, advance, retrying]);

  // --- step 1 → 2: read the file -------------------------------------------

  const runRead = useCallback(
    async (chosen: File) => {
      if (readStartedRef.current) return;
      readStartedRef.current = true;
      setFileError(null);
      setReadError(null);
      setReadPhase("extracting");
      setExtraction(null);

      try {
        // The client is loaded here, not at module scope: it constructs a
        // Worker, and the parser it starts must stay out of every eager graph.
        const { extractPdf } = await import("./pdfExtractClient");
        const extracted = await extractPdf(chosen, (progress) => {
          setExtraction(progress);
        });
        setExtraction({
          page: extracted.pageCount,
          pageCount: extracted.pageCount,
          candidates: extracted.candidates.length,
        });
        setDroppedCandidateCount(extracted.droppedCandidateCount);
        // A Back during extraction abandons the read rather than creating a
        // job for a file the member walked away from.
        if (stepRef.current !== 1) {
          readStartedRef.current = false;
          return;
        }

        setReadPhase("creating");
        const created = await pdfImportService.create(catalogueId, {
          fileName: chosen.name,
          pageCount: extracted.pageCount,
        });
        setJob(created);
        const canonical = catalogueSlug(loadedName ?? chosen.name, catalogueId);
        void navigate(
          `/manage/catalogue/${canonical}/import/pdf/${created.id}`,
          { replace: true },
        );

        setReadPhase("uploading");
        const targets = await pdfImportService.stageCandidates(
          catalogueId,
          created.id,
          extracted.uploads,
        );
        const previews: Record<string, string> = {};
        for (const target of targets) {
          if (target.variant === "square_sm") {
            previews[target.entryId] = target.url;
          }
        }
        setCandidatePreviews(previews);

        // A textless page is staged as its own original, never as a candidate:
        // the worker reads it as vision input and Review can move it in by
        // hand. It gets no `square_sm` variant because it is not a thumbnail.
        const scannedPageRenders = await pdfImportService.stageScans(
          catalogueId,
          created.id,
          extracted.scans,
        );

        setReadPhase("analyzing");
        const analyzed = await pdfImportService.analyze(
          catalogueId,
          created.id,
          {
            transcript: extracted.transcript,
            candidates: extracted.candidates,
            pageText: extracted.pageText,
            scannedPages: extracted.scannedPages,
            scannedPageRenders,
          },
        );
        setJob(analyzed);
      } catch (error) {
        console.error("PDF read failed:", error);
        setReadPhase("error");
        setReadError(readErrorMessage(error));
        readStartedRef.current = false;
      }
    },
    [catalogueId, loadedName, navigate],
  );

  // --- step 1 handlers ------------------------------------------------------

  const handleFile = (chosen: File) => {
    const refusal = pdfFileRefusal(chosen);
    if (refusal !== null) {
      setFileError(refusal);
      return;
    }
    setFile(chosen);
    setFileError(null);
    // Everything downstream belongs to the previous file.
    setJob(null);
    setRows([]);
    setSelectedRowIds(new Set());
    setSkippedFields([]);
    setReadError(null);
    setReadPhase("extracting");
    setExtraction(null);
    setCandidatePreviews({});
    setDroppedCandidateCount(0);
    setRetrying(false);
    setRetryError(null);
    readStartedRef.current = false;
    stepRef.current = 0;
    setActive(0);
    setHighestStepVisited(0);
  };

  const goToRead = () => {
    if (file === null) return;
    advance(1);
    void runRead(file);
  };

  const goBackToFile = () => {
    readStartedRef.current = false;
    stepRef.current = 0;
    setActive(0);
  };

  // --- step 3 handlers ------------------------------------------------------

  const reviewRows = useMemo<PdfReviewRow[]>(
    () => attachPdfIssues(rows),
    [rows],
  );

  const handleEditCell = (
    rowId: string,
    field: ImportFieldKey,
    value: string,
  ) => {
    setRows((previous) =>
      previous.map((row) =>
        row.rowId === rowId
          ? { ...row, values: { ...row.values, [field]: value } }
          : row,
      ),
    );
  };

  const handleAddRow = () => {
    const row = newPdfRow();
    setRows((previous) => [...previous, row]);
    setSelectedRowIds((previous) => new Set(previous).add(row.rowId));
  };

  /** One candidate's review thumbnail; the session URL, or the staged key. */
  const previewFor = useCallback(
    (entryId: string) =>
      candidatePreviewUrl(entryId, {
        previews: candidatePreviews,
        staging:
          job === null
            ? null
            : {
                uploaderId: job.uploaderId ?? catalogue?.userId ?? null,
                catalogueId: catalogueId ?? "",
                jobId: job.id,
              },
      }),
    [candidatePreviews, job, catalogue?.userId, catalogueId],
  );

  /**
   * Every assignable photo: the candidates in rank order, then each scan by
   * page. One catalog is what makes the move gate and the confirm payload
   * indifferent to which population an entry id came from.
   */
  const photosById = useMemo(
    () =>
      reviewPhotoCatalog(job?.candidates ?? [], job?.scans ?? [], previewFor),
    [job?.candidates, job?.scans, previewFor],
  );

  const handleMovePhoto = useCallback(
    (
      entryId: string,
      toRowId: string,
      atIndex?: number,
    ): PdfPhotoMoveStatus => {
      // Only an id this import extracted or rendered may join a row: a stale
      // or forged entry id is refused the same way a missing row is.
      if (!photosById.has(entryId)) {
        return "missing";
      }
      const moved = movePdfPhoto(rows, entryId, toRowId, atIndex);
      if (moved.status === "moved" || moved.status === "reordered") {
        setRows(moved.rows);
      }
      return moved.status;
    },
    [photosById, rows],
  );

  const handleRemovePhoto = useCallback(
    (entryId: string) => {
      const removed = removePdfPhoto(rows, entryId);
      if (removed.status === "removed") setRows(removed.rows);
    },
    [rows],
  );

  const handleReorderPhoto = useCallback(
    (rowId: string, fromIndex: number, toIndex: number) => {
      const reordered = reorderPdfPhoto(rows, rowId, fromIndex, toIndex);
      if (reordered.status === "reordered") setRows(reordered.rows);
    },
    [rows],
  );

  /**
   * Re-run only the failed chunks.
   *
   * The route claims no analysis from the day's allowance, so this is not a
   * second import. It answers `analyzing`; the poll above then either refreshes
   * the rows (a `ready` job, where the server kept every existing row and
   * appended the new works) or says the unread ranges are still unread. The
   * reviewed rows are never discarded on the way.
   */
  const handleRetryFailedPages = useCallback(async () => {
    if (job === null || retrying) return;
    setRetrying(true);
    setRetryError(null);
    try {
      const started = await pdfImportService.retry(catalogueId, job.id);
      setJob(started);
      if (started.status === "ready") {
        applyRows(started);
        setRetrying(false);
      }
    } catch (error) {
      console.error("PDF import retry failed:", error);
      setRetrying(false);
      setRetryError(
        "The pages could not be retried. The reviewed rows are unchanged — try again.",
      );
    }
  }, [job, retrying, catalogueId, applyRows]);

  const viewSource = useCallback(
    (picked?: File) => {
      const source = picked ?? file;
      if (source === null) return;
      if (picked !== undefined) setFile(picked);
      const url = URL.createObjectURL(source);
      window.open(url, "_blank", "noopener,noreferrer");
      // A new tab reads the blob immediately; revoking later lets the tab
      // finish loading without leaking the object URL for the whole session.
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    },
    [file],
  );

  // --- guards ---------------------------------------------------------------

  if (!catalogueId || (rawJobId !== undefined && jobId === null)) {
    return <Alert color="red">Invalid import address</Alert>;
  }
  if (notFound) {
    return (
      <Alert color="red" title="Import not found">
        This import does not exist, or it belongs to someone else.
      </Alert>
    );
  }
  if (loadError) {
    return <Alert color="red">{loadError}</Alert>;
  }
  if (loadedName === null) {
    return <Loader />;
  }

  const fileName = file?.name ?? job?.fileName ?? null;

  return (
    <>
      <Text size="h2" mb="xl">
        Import artworks from PDF
      </Text>
      <Text size="sm" c="dimmed" mb="xl">
        Being imported into <b>{loadedName}</b>.
      </Text>

      <Stepper active={active} onStepClick={handleStepClick}>
        <Stepper.Step label="Select PDF" description="Choose a .pdf file">
          <PdfFileStep
            fileName={fileName}
            error={fileError}
            onFile={handleFile}
            onReject={setFileError}
          />
          <Group justify="space-between" mt="xl">
            <Button
              variant="outline"
              onClick={() => void navigate(`/manage/catalogue/${param ?? ""}`)}
            >
              Cancel
            </Button>
            <Button onClick={goToRead} disabled={file === null}>
              Next
            </Button>
          </Group>
        </Stepper.Step>

        <Stepper.Step
          label="Read document"
          description="Read the text in this tab"
        >
          <PdfReadStep
            phase={readPhase}
            extraction={extraction}
            job={job}
            error={readError}
            onBack={goBackToFile}
          />
        </Stepper.Step>

        <Stepper.Step
          label="Review & fix"
          description="Check every row before importing"
        >
          <PdfReviewStep
            rows={reviewRows}
            fields={reviewFields}
            selectedRowIds={selectedRowIds}
            onSelectionChange={setSelectedRowIds}
            onEditCell={handleEditCell}
            onAddRow={handleAddRow}
            onBack={goBackToFile}
            onConfirm={() => advance(3)}
            skippedFields={skippedFields}
            failedPageRanges={job?.result?.failedPageRanges ?? []}
            scans={job?.scans ?? []}
            photosById={photosById}
            pageCount={job?.pageCount ?? 1}
            onMovePhoto={handleMovePhoto}
            onRemovePhoto={handleRemovePhoto}
            onReorderPhoto={handleReorderPhoto}
            onRetryFailedPages={() => void handleRetryFailedPages()}
            retrying={retrying}
            retryError={retryError}
            droppedCandidateCount={droppedCandidateCount}
            hasSourceFile={file !== null}
            onViewSource={viewSource}
          />
        </Stepper.Step>

        <Stepper.Step label="Import" description="Write to the catalogue">
          {job === null ? null : (
            <PdfImportStep
              rows={reviewRows}
              selectedRowIds={selectedRowIds}
              catalogueId={catalogueId}
              jobId={job.id}
              catalogueSlugParam={catalogueSlug(loadedName, catalogueId)}
              initialJob={job}
              onStarted={setJob}
              skippedFields={skippedFields}
            />
          )}
        </Stepper.Step>
      </Stepper>
    </>
  );
};

export default PdfImportPage;
