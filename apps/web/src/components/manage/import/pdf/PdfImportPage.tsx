import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Alert, Button, Group, Stepper, Text } from "@mantine/core";
import { modals } from "@mantine/modals";
import { Link, useNavigate, useParams } from "react-router-dom";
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
import PageHead from "@/metadata/PageHead";
import PageLoader from "@/components/PageLoader";
import { pageTitle } from "@/metadata/pageTitle";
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
import { jobExpired } from "./jobPhase";
import {
  clearReviewState,
  mergeReviewRows,
  readReviewState,
  writeReviewState,
} from "./pdfReviewState";
import PdfActiveJobBanner from "./PdfActiveJobBanner";
import PdfFileStep from "./steps/PdfFileStep";
import PdfReadStep, { type PdfReadPhase } from "./steps/PdfReadStep";
import PdfReviewStep from "./steps/PdfReviewStep";
import PdfImportStep from "./steps/PdfImportStep";

/** How often the read step asks the job which chunk is being read. */
const POLL_INTERVAL_MS = 250;

/** Stable modal id: a second click cannot stack another discard dialog. */
const DISCARD_MODAL_ID = "discard-pdf-import";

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
 * A failed job's stored error is diagnostic (a chunk's validator complaint or
 * a transport message), not copy for a person. Keep the one actionable case
 * and give everything else the system-error shape.
 */
const jobReadErrorMessage = (error: string | undefined): string => {
  if (error?.includes("OpenRouter is not configured")) {
    return "The document reader is not configured on this server, so nothing was imported. Ask the site owner to set the OpenRouter key.";
  }
  return "The document could not be read. Nothing was imported — try again.";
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
  /**
   * `null` until the browser extraction (this tab) or the job read names a
   * count. The extraction's value wins for immediate display; only a reload
   * with no extraction this session takes the job's persisted count.
   */
  const [droppedCandidateCount, setDroppedCandidateCount] = useState<
    number | null
  >(null);

  // Step 3 — the editable rows.
  const [rows, setRows] = useState<PdfImportRow[]>([]);
  const [selectedRowIds, setSelectedRowIds] = useState<Set<string>>(new Set());
  const [skippedFields, setSkippedFields] = useState<string[]>([]);
  const [retrying, setRetrying] = useState(false);
  const [retryError, setRetryError] = useState<string | null>(null);

  const [active, setActive] = useState(0);
  const [highestStepVisited, setHighestStepVisited] = useState(0);
  const [notFound, setNotFound] = useState(false);

  // The bare route's unfinished job, shown as Resume / Discard above the
  // dropzone. It is not the page's `job`: Resume navigates to the job address
  // and the normal load takes over from there.
  const [activeJob, setActiveJob] = useState<PdfImportRead | null>(null);
  const [discarding, setDiscarding] = useState(false);
  // The job the member just discarded. The address effect must not keep its
  // `:jobId` while the bare alias is being canonicalised right after reset.
  const [discardedJobId, setDiscardedJobId] = useState<string | null>(null);

  const readStartedRef = useRef(false);
  // The job whose rows this page has already merged, so the save effect cannot
  // write the server's rows over a saved draft before hydration has run.
  const hydratedJobRef = useRef<string | null>(null);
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

  // --- the bare route's unfinished job -------------------------------------

  const refreshActive = useCallback(async () => {
    if (!catalogueId) return;
    try {
      setActiveJob(await pdfImportService.active(catalogueId));
    } catch (error) {
      // The banner is an offer, not the page: a failed probe leaves the file
      // step usable and the create route still guards the one-job rule.
      console.error("Could not read the unfinished PDF import:", error);
    }
  }, [catalogueId]);

  useEffect(() => {
    if (!catalogueId || rawJobId !== undefined) return;
    let cancelled = false;
    void pdfImportService
      .active(catalogueId)
      .then((job) => {
        if (!cancelled) setActiveJob(job);
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          console.error("Could not read the unfinished PDF import:", error);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [catalogueId, rawJobId]);

  // --- a job named by the address ------------------------------------------

  const applyRows = useCallback(
    (loaded: PdfImportRead) => {
      if (!loaded.result) return;
      // The server holds the linker's rows and assignments; this browser's
      // draft holds the member's edits, moves and selection. Merge before the
      // table renders so a reload never flashes the server's arrangement first.
      const saved = readReviewState(catalogueId, loaded.id);
      const photoIds = new Set([
        ...loaded.candidates.map((candidate) => candidate.entryId),
        ...loaded.scans.map((scan) => scan.entryId),
      ]);
      const merged = mergeReviewRows(
        loaded.result.rows,
        saved?.rows ?? [],
        photoIds,
      );
      const present = new Set(merged.map((row) => row.rowId));
      const alreadyHydrated = hydratedJobRef.current === loaded.id;
      hydratedJobRef.current = loaded.id;
      setRows(merged);
      // A saved draft restores exactly the member's ticks; only a first visit
      // (no draft) starts with every row selected. A retry in this same
      // session appends rows, so those join the selection rather than
      // silently staying out of Confirm.
      setSelectedRowIds((previous) => {
        if (saved !== null && !alreadyHydrated) {
          return new Set(saved.selectedRowIds.filter((id) => present.has(id)));
        }
        const next = new Set([...previous].filter((id) => present.has(id)));
        for (const row of merged) {
          if (!alreadyHydrated || !previous.has(row.rowId)) {
            next.add(row.rowId);
          }
        }
        return next;
      });
      setSkippedFields(loaded.result.skippedFields);
      // The session value is already on screen; the reloaded job is the one
      // that keeps the dropped-candidate notice across a refresh.
      setDroppedCandidateCount(
        (current) => current ?? loaded.droppedCandidateCount,
      );
      // An imported job's draft has served its purpose; a tab closed before
      // Confirm's answer must not leave a stale table for a finished job.
      if (loaded.status === "imported")
        clearReviewState(catalogueId, loaded.id);
    },
    [catalogueId],
  );

  // Persist only after hydration and only while the review can still change.
  // `confirming`/`imported`/`failed` drafts are left to Confirm's clear.
  useEffect(() => {
    if (job === null || hydratedJobRef.current !== job.id) return;
    if (job.status !== "ready" && job.status !== "analyzing") return;
    writeReviewState(catalogueId, job.id, {
      rows,
      selectedRowIds: [...selectedRowIds],
    });
  }, [rows, selectedRowIds, job, catalogueId]);

  // Only fetch a job the address names and this page does not already hold.
  // The create handler sets `job` and rewrites the address in the same turn,
  // so the new `:jobId` is not fetched again.
  useEffect(() => {
    if (!catalogueId || jobId === null || job?.id === jobId) return;
    // A job the member just discarded must not be fetched again by the state
    // reset that put the page back on the file step; the row is terminal.
    if (jobId === discardedJobId) return;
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
          if (loaded.confirmProgress !== undefined) {
            // The analysis succeeded and the write failed: the member belongs
            // in the import step's error, with the summary it carries.
            applyRows(loaded);
            advance(3);
          } else {
            setReadPhase("error");
            console.error("[pdf-import] analysis failed", loaded.error);
            setReadError(jobReadErrorMessage(loaded.error));
            advance(1);
          }
        } else if (loaded.status === "uploading") {
          // The source PDF was never stored, so an uploading job can only
          // continue by re-picking the same file. Stay on step one with the
          // resume banner; choosing the same file continues this job instead
          // of creating a second one.
          stepRef.current = 0;
          setActive(0);
        } else if (loaded.status === "discarded") {
          setNotFound(true);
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
  }, [catalogueId, jobId, job?.id, discardedJobId, applyRows, advance]);

  // --- canonical address ----------------------------------------------------

  useEffect(() => {
    if (!param || loadedName === null || !catalogueId) return;
    const canonical = catalogueSlug(loadedName, catalogueId);
    // The address's job id is kept while the job read is still in flight: a
    // `job === null` here means "not loaded yet", not "no job", and dropping
    // the segment would send the member back to the file step mid-load.
    const suffix =
      job !== null
        ? `/${job.id}`
        : rawJobId === undefined || rawJobId === discardedJobId
          ? ""
          : `/${rawJobId}`;
    const target = `/manage/catalogue/${canonical}/import/pdf${suffix}`;
    const current = `/manage/catalogue/${param}/import/pdf${
      rawJobId === undefined ? "" : `/${rawJobId}`
    }`;
    if (target === current) return;
    void navigate(target, { replace: true });
  }, [param, rawJobId, loadedName, catalogueId, job, discardedJobId, navigate]);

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
                "Could not read the failed pages again. The reviewed rows are unchanged — try again.",
              );
              return;
            }
            setReadPhase("error");
            console.error("[pdf-import] analysis failed", current.error);
            setReadError(jobReadErrorMessage(current.error));
          }
        } catch (error) {
          console.error("Could not read PDF import progress:", error);
          if (cancelled) return;
          if (retrying) {
            setRetrying(false);
            setRetryError(
              "Could not read the progress. The reviewed rows are unchanged — reopen this import to check.",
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
    async (chosen: File, resume: PdfImportRead | null = null) => {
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

        let created: PdfImportRead;
        if (resume !== null) {
          // The uploading job was created before the PDF was even staged, so
          // the local file is the only identity it can resume with: name, byte
          // size and page count must all agree. A different PDF is refused
          // rather than analysed into the old job (whose rows describe
          // another file).
          const sameName = chosen.name === resume.fileName;
          const sameSize = chosen.size === resume.fileSize;
          const samePageCount = extracted.pageCount === resume.pageCount;
          if (!sameName || !sameSize || !samePageCount) {
            setFileError(
              !sameName
                ? `This file is “${chosen.name}”, but the import was started with “${resume.fileName}”. Choose the same PDF, or discard this import and start over.`
                : !sameSize
                  ? `This file is ${chosen.size} bytes, but the import was started with ${resume.fileSize} bytes. Choose the same PDF, or discard this import and start over.`
                  : `This PDF has ${extracted.pageCount} pages, but the import was started with ${resume.pageCount}. Choose the same PDF, or discard this import and start over.`,
            );
            setReadPhase("extracting");
            readStartedRef.current = false;
            stepRef.current = 0;
            setActive(0);
            return;
          }
          created = resume;
          setReadPhase("uploading");
        } else {
          setReadPhase("creating");
          created = await pdfImportService.create(catalogueId, {
            fileName: chosen.name,
            fileSize: chosen.size,
            pageCount: extracted.pageCount,
          });
          setDiscardedJobId(null);
          setJob(created);
          const canonical = catalogueSlug(
            loadedName ?? chosen.name,
            catalogueId,
          );
          void navigate(
            `/manage/catalogue/${canonical}/import/pdf/${created.id}`,
            { replace: true },
          );
        }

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
            droppedCandidateCount: extracted.droppedCandidateCount,
          },
        );
        setJob(analyzed);
      } catch (error) {
        // The API refuses a second job for the same member and Catalogue. That
        // is not a read failure: fetch the job it found and offer the same
        // Resume / Discard banner the file step would have shown on load.
        if (
          resume === null &&
          error instanceof ApiRequestError &&
          error.status === 409
        ) {
          setReadPhase("extracting");
          setReadError(null);
          readStartedRef.current = false;
          stepRef.current = 0;
          setActive(0);
          await refreshActive();
          return;
        }
        console.error("PDF read failed:", error);
        setReadPhase("error");
        setReadError(readErrorMessage(error));
        readStartedRef.current = false;
      }
    },
    [catalogueId, loadedName, navigate, refreshActive],
  );

  // --- step 1 handlers ------------------------------------------------------

  const handleFile = (chosen: File) => {
    const refusal = pdfFileRefusal(chosen);
    if (refusal !== null) {
      setFileError(refusal);
      return;
    }
    // An unfinished job owns this catalogue and this member. Another file is
    // not allowed to replace it silently; the banner's Resume or Discard is
    // the only way forward. An uploading job is the exception: it was created
    // before its source was read, so re-picking the same file is its resume.
    const activeImport = job ?? activeJob;
    const uploadingJob =
      job?.status === "uploading"
        ? job
        : activeJob?.status === "uploading"
          ? activeJob
          : null;
    if (
      activeImport !== null &&
      !jobExpired(activeImport) &&
      activeImport.status !== "uploading" &&
      activeImport.status !== "imported" &&
      activeImport.status !== "failed" &&
      activeImport.status !== "discarded"
    ) {
      setFileError(
        "Resume or discard the unfinished import before choosing another PDF.",
      );
      return;
    }
    setFile(chosen);
    setFileError(null);
    // A resumed uploading job is the job this file continues. Dropping it here
    // would make the read create a second job, which the API refuses; every
    // other status belongs to the previous file and is cleared.
    const resumeJob = uploadingJob;
    if (resumeJob !== null && jobExpired(resumeJob)) {
      setFileError(
        "This import has expired. Discard it and start over to import this PDF.",
      );
      return;
    }
    setJob(resumeJob);
    if (resumeJob !== null && job === null) {
      // The bare route is continuing the server's uploading job; name it in
      // the address before the read begins so a refresh finds it again.
      const canonical = catalogueSlug(loadedName ?? chosen.name, catalogueId);
      void navigate(
        `/manage/catalogue/${canonical}/import/pdf/${resumeJob.id}`,
        { replace: true },
      );
    }
    setRows([]);
    setSelectedRowIds(new Set());
    setSkippedFields([]);
    setReadError(null);
    setReadPhase("extracting");
    setExtraction(null);
    setCandidatePreviews({});
    setDroppedCandidateCount(null);
    setRetrying(false);
    setRetryError(null);
    hydratedJobRef.current = null;
    readStartedRef.current = false;
    stepRef.current = 0;
    setActive(0);
    setHighestStepVisited(0);
    // One file at a time: choosing a PDF starts the read immediately, with no
    // second "Next" confirmation between the dropzone and extraction.
    advance(1);
    void runRead(chosen, resumeJob);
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
                // The staging prefix belongs to the job's uploader, never the
                // catalogue's owner: a collaborator's resumed review must
                // address their own staged thumbnails.
                uploaderId: job.uploaderId,
                catalogueId: catalogueId ?? "",
                jobId: job.id,
              },
      }),
    [candidatePreviews, job, catalogueId],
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
        "Could not read the failed pages again. The reviewed rows are unchanged — try again.",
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

  // --- resume and discard --------------------------------------------------

  const resumeJob = useCallback(() => {
    if (activeJob === null || loadedName === null || !catalogueId) return;
    void navigate(
      `/manage/catalogue/${catalogueSlug(loadedName, catalogueId)}/import/pdf/${activeJob.id}`,
    );
  }, [activeJob, catalogueId, loadedName, navigate]);

  /**
   * Resume the job the address already names: Back from a read or a review
   * leaves the job in state, so the banner can return to the phase it reached
   * without re-reading the document or creating another job.
   */
  const resumeCurrentJob = useCallback(() => {
    if (job === null || jobExpired(job)) return;
    if (job.status === "analyzing") {
      advance(1);
      return;
    }
    if (job.status === "ready") {
      applyRows(job);
      advance(2);
      return;
    }
    if (job.status === "confirming") {
      applyRows(job);
      advance(3);
    }
  }, [advance, applyRows, job]);

  const resetToFileStep = useCallback(() => {
    setFile(null);
    setFileError(null);
    setJob(null);
    setRows([]);
    setSelectedRowIds(new Set());
    setSkippedFields([]);
    setReadError(null);
    setReadPhase("extracting");
    setExtraction(null);
    setCandidatePreviews({});
    setDroppedCandidateCount(null);
    setRetrying(false);
    setRetryError(null);
    setActiveJob(null);
    hydratedJobRef.current = null;
    readStartedRef.current = false;
    stepRef.current = 0;
    setActive(0);
    setHighestStepVisited(0);
  }, []);

  const discardJob = useCallback(
    async (target: PdfImportRead) => {
      setDiscarding(true);
      try {
        await pdfImportService.discard(catalogueId, target.id);
        // The draft belongs to a job that no longer exists; clearing it here
        // is what makes "Discard & start over" actually start over.
        clearReviewState(catalogueId, target.id);
        setDiscardedJobId(target.id);
        resetToFileStep();
        modals.closeAll();
        if (loadedName !== null) {
          void navigate(
            `/manage/catalogue/${catalogueSlug(loadedName, catalogueId)}/import/pdf`,
            { replace: true },
          );
        }
      } catch (error) {
        console.error("Could not discard PDF import:", error);
        // Keep the dialog open so the discard can be retried, and say what
        // survived: the job and its staged photos are still there.
        modals.updateModal({
          modalId: DISCARD_MODAL_ID,
          children: (
            <Alert color="red" title="Could not discard the import">
              Nothing was deleted. The import and its staged photos are still
              there — check your connection and try again.
            </Alert>
          ),
          cancelProps: {},
          confirmProps: { color: "red" },
          closeOnClickOutside: true,
          closeOnEscape: true,
        });
      } finally {
        setDiscarding(false);
      }
    },
    [catalogueId, loadedName, navigate, resetToFileStep],
  );

  const confirmDiscard = useCallback(
    (target: PdfImportRead) => {
      modals.openConfirmModal({
        modalId: DISCARD_MODAL_ID,
        title: "Discard this import?",
        centered: true,
        closeOnConfirm: false,
        children: (
          <Text size="sm">
            “{target.fileName}” and the photos staged for it will be deleted.
            The rows you reviewed live only in this browser, so they will be
            lost. You can start a new import afterwards.
          </Text>
        ),
        labels: { confirm: "Discard import", cancel: "Keep import" },
        confirmProps: { color: "red" },
        onConfirm: () => {
          modals.updateModal({
            modalId: DISCARD_MODAL_ID,
            children: <Text size="sm">Discarding…</Text>,
            cancelProps: { disabled: true },
            confirmProps: { color: "red", loading: true },
            closeOnClickOutside: false,
            closeOnEscape: false,
          });
          void discardJob(target);
        },
      });
    },
    [discardJob],
  );

  const handleImported = useCallback(() => {
    if (job === null) return;
    clearReviewState(catalogueId, job.id);
  }, [catalogueId, job]);

  // --- guards ---------------------------------------------------------------

  const head = (
    <PageHead title={pageTitle("Import artworks from PDF", catalogue?.name)} />
  );

  if (!catalogueId || (rawJobId !== undefined && jobId === null)) {
    return (
      <>
        {head}
        <Alert color="red">Invalid import address</Alert>
      </>
    );
  }
  if (notFound) {
    return (
      <>
        {head}
        <Alert color="red" title="Could not open this import">
          <Text size="sm">
            This import does not exist, or it belongs to someone else. Nothing
            was imported — return to the catalogue to start again.
          </Text>
          <Button
            component={Link}
            to={
              loadedName === null
                ? `/manage/catalogue/${param ?? ""}`
                : `/manage/catalogue/${catalogueSlug(loadedName, catalogueId)}`
            }
            variant="default"
            mt="sm"
          >
            Back to catalogue
          </Button>
        </Alert>
      </>
    );
  }
  if (loadError) {
    return (
      <>
        {head}
        <Alert color="red">{loadError}</Alert>
      </>
    );
  }
  if (loadedName === null) {
    return (
      <>
        {head}
        <PageLoader label="Loading import" />
      </>
    );
  }

  const fileName = file?.name ?? job?.fileName ?? null;
  const expired = job !== null && jobExpired(job);
  const unfinishedJob = job ?? activeJob;
  const unfinished =
    unfinishedJob !== null &&
    !jobExpired(unfinishedJob) &&
    unfinishedJob.status !== "imported" &&
    unfinishedJob.status !== "failed" &&
    unfinishedJob.status !== "discarded";
  const continuingUpload = unfinished && unfinishedJob?.status === "uploading";

  return (
    <>
      {head}
      <Text size="h2" mb="xl">
        Import artworks from PDF
      </Text>
      <Text size="sm" c="dimmed" mb="xl">
        Being imported into <b>{loadedName}</b>.
      </Text>

      {expired && job?.status !== "imported" ? (
        <Alert color="red" mb="md" title="This import has expired">
          <Text size="sm">
            Imports expire seven days after they start. This one can no longer
            be confirmed. Discard it to start over with the same PDF.
          </Text>
          {job?.status !== "confirming" ? (
            <Button
              variant="default"
              color="red"
              mt="sm"
              onClick={() => confirmDiscard(job)}
              disabled={discarding}
              loading={discarding}
            >
              Discard &amp; start over
            </Button>
          ) : null}
        </Alert>
      ) : null}

      <Stepper active={active} onStepClick={handleStepClick}>
        <Stepper.Step label="Select PDF" description="Choose a .pdf file">
          {unfinished && unfinishedJob !== null ? (
            <PdfActiveJobBanner
              job={unfinishedJob}
              resumable={unfinishedJob.status !== "uploading"}
              onResume={job === null ? resumeJob : resumeCurrentJob}
              onDiscard={() => confirmDiscard(unfinishedJob)}
              discardable={
                unfinishedJob.status !== "confirming" &&
                unfinishedJob.status !== "imported"
              }
              discarding={discarding}
            />
          ) : null}
          {!unfinished || continuingUpload ? (
            <PdfFileStep
              fileName={fileName}
              continuing={continuingUpload}
              error={fileError}
              onFile={handleFile}
              onReject={setFileError}
            />
          ) : null}
          <Group justify="flex-start" mt="xl">
            <Button
              variant="outline"
              onClick={() => void navigate(`/manage/catalogue/${param ?? ""}`)}
            >
              Cancel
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
            onMovePhoto={handleMovePhoto}
            onRemovePhoto={handleRemovePhoto}
            onReorderPhoto={handleReorderPhoto}
            onRetryFailedPages={() => void handleRetryFailedPages()}
            retrying={retrying}
            retryError={retryError}
            droppedCandidateCount={droppedCandidateCount ?? 0}
            expired={expired}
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
              onImported={handleImported}
              skippedFields={skippedFields}
            />
          )}
        </Stepper.Step>
      </Stepper>
    </>
  );
};

export default PdfImportPage;
