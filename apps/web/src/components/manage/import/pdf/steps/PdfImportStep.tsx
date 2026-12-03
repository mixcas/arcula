import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Alert, Button, Card, Group, Text } from "@mantine/core";
import { Link } from "react-router-dom";
import {
  IMPORT_FIELD_BY_KEY,
  type ImportFieldKey,
  type PdfConfirmProgress,
  type PdfImportRead,
} from "@arcula/shared";
import Progress from "@/components/Progress";
import { pdfImportService } from "@/services/pdfImportService";
import {
  isPdfRowImportable,
  toConfirmRow,
  type PdfReviewRow,
} from "../pdfRowModel";

/** How often the import step asks the job for its confirm progress. */
const POLL_INTERVAL_MS = 250;

interface PdfImportStepProps {
  rows: PdfReviewRow[];
  selectedRowIds: Set<string>;
  catalogueId: string;
  jobId: string;
  catalogueSlugParam: string;
  /**
   * The job as the page loaded it. A refresh on an already-confirming job must
   * poll what is running, not POST the batch a second time.
   */
  initialJob: PdfImportRead;
  /** Told about the confirming job so a remount resumes instead of re-posting. */
  onStarted?: (job: PdfImportRead) => void;
  /**
   * Called once the job reaches `imported`. The page clears the browser's
   * saved review draft here — after the server has the works, never before.
   */
  onImported?: () => void;
  /** Fields the PDF carried that this Catalogue does not record. */
  skippedFields: string[];
}

/**
 * Stepper step 4: confirm the selected rows and follow the background write.
 *
 * The POST happens once, when this step mounts, and `startedRef` is what stops
 * React StrictMode's second effect setup from posting the batch twice — a
 * confirm is a real write of real documents, not a request that can be
 * repeated for free. The request returns `confirming`; progress then comes from
 * the job read the review step already polls, rendered as the spec's
 * `Importing X of Y artworks…`.
 *
 * Nothing is retried from here and there is no cancel: the batch either lands
 * Published or the job reports why it did not.
 */
const PdfImportStep: React.FC<PdfImportStepProps> = ({
  rows,
  selectedRowIds,
  catalogueId,
  jobId,
  catalogueSlugParam,
  initialJob,
  onStarted,
  onImported,
  skippedFields,
}) => {
  const [job, setJob] = useState<PdfImportRead | null>(initialJob);
  const [progress, setProgress] = useState<PdfConfirmProgress | null>(
    initialJob.confirmProgress ?? null,
  );
  const [requestError, setRequestError] = useState<string | null>(null);

  // Set the moment the POST starts; survives StrictMode's setup/cleanup/setup.
  const startedRef = useRef(false);
  // The browser's review draft is cleared once, on the first `imported` read.
  const importedRef = useRef(false);

  const notifyImported = useCallback(
    (current: PdfImportRead): void => {
      if (current.status !== "imported" || importedRef.current) return;
      importedRef.current = true;
      onImported?.();
    },
    [onImported],
  );

  const selected = useMemo(
    () =>
      rows.filter(
        (row) => selectedRowIds.has(row.rowId) && isPdfRowImportable(row),
      ),
    [rows, selectedRowIds],
  );

  useEffect(() => {
    // Setup runs once and is never cancelled. Under StrictMode React runs
    // setup → cleanup → setup; a cleanup that cancelled the write would
    // silence the only run there is (the ref blocks the second setup), and a
    // polling loop must likewise keep its one chain alive or the member would
    // sit on "Confirming…" while the job completes unseen. React makes a
    // setState after unmount a no-op, so the loop needs no teardown.
    if (startedRef.current) return;
    startedRef.current = true;

    const poll = async (): Promise<void> => {
      try {
        const current = await pdfImportService.get(catalogueId, jobId);
        if (!current) {
          setRequestError(
            "This import no longer exists. Nothing was written — go back to the catalogue.",
          );
          return;
        }
        setJob(current);
        if (current.confirmProgress) setProgress(current.confirmProgress);
        notifyImported(current);
        if (current.status === "imported" || current.status === "failed") {
          return;
        }
      } catch (error) {
        console.error("Could not read import progress:", error);
        setRequestError(
          "Could not read the import progress. The works may still be publishing — reopen the catalogue to check.",
        );
        return;
      }
      setTimeout(() => void poll(), POLL_INTERVAL_MS);
    };

    const run = async (): Promise<void> => {
      // A refresh on a job that is already writing, or already written, must
      // not post the batch again. `confirming` resumes the poll; the terminal
      // states render what the job carries.
      if (initialJob.status === "imported" || initialJob.status === "failed") {
        setProgress(
          initialJob.confirmProgress ?? {
            completed: 0,
            total: 0,
            inserted: 0,
            rejected: 0,
          },
        );
        notifyImported(initialJob);
        return;
      }
      if (initialJob.status === "confirming") {
        await poll();
        return;
      }
      if (selected.length === 0) {
        setProgress({ completed: 0, total: 0, inserted: 0, rejected: 0 });
        return;
      }
      try {
        const started = await pdfImportService.confirm(
          catalogueId,
          jobId,
          selected.map(toConfirmRow),
        );
        setJob(started);
        onStarted?.(started);
        notifyImported(started);
        setProgress(
          started.confirmProgress ?? {
            completed: 0,
            total: selected.length,
            inserted: 0,
            rejected: 0,
          },
        );
        // A job that was already imported (or failed) needs no poll.
        if (started.status === "imported" || started.status === "failed") {
          return;
        }
        await poll();
      } catch (error) {
        console.error("PDF import confirm failed:", error);
        setRequestError(
          "Could not import. The catalogue was left unchanged — try again.",
        );
      }
    };

    void run();
    // Deliberately no teardown: see the comment above.
  }, [catalogueId, jobId, selected, initialJob, onStarted, notifyImported]);

  const viewCatalogue = (
    <Group justify="center" mt="xl">
      <Button component={Link} to={`/manage/catalogue/${catalogueSlugParam}`}>
        View catalogue
      </Button>
    </Group>
  );

  if (requestError) {
    return (
      <>
        <Alert color="red" title="Could not import">
          <Text size="sm">{requestError}</Text>
        </Alert>
        {viewCatalogue}
      </>
    );
  }

  if (progress === null) {
    return (
      <Card shadow="sm" p="lg">
        <Text fw={600} mb="xs">
          Confirming the import…
        </Text>
        <Progress
          value={50}
          animated
          mb="sm"
          aria-label="Confirming the import"
        />
        <Text size="sm" c="dimmed">
          Sending the reviewed rows.
        </Text>
      </Card>
    );
  }

  if (job?.status === "failed") {
    return (
      <>
        <Alert color="red" title="Could not import">
          <Text size="sm">
            {job.error ??
              "The works could not be written. Reopen the catalogue to check what landed."}
          </Text>
        </Alert>
        {viewCatalogue}
      </>
    );
  }

  if (job?.status !== "imported") {
    const percent =
      progress.total > 0 ? (progress.completed / progress.total) * 100 : 0;
    return (
      <Card shadow="sm" p="lg">
        <Text fw={600} mb="xs">
          Importing {progress.completed} of {progress.total} artworks…
        </Text>
        <Progress
          value={percent}
          animated
          mb="sm"
          aria-label="Importing artworks"
        />
        <Text size="sm" c="dimmed">
          The works are written as Published.
        </Text>
      </Card>
    );
  }

  const failed = progress.rejected > 0;
  const headline =
    progress.inserted === 0 && progress.rejected === 0
      ? "Nothing was imported"
      : failed
        ? `${progress.inserted} imported, ${progress.rejected} rejected`
        : `${progress.inserted} artwork${progress.inserted === 1 ? "" : "s"} imported`;

  const skippedLabels = skippedFields.map(
    (field) => IMPORT_FIELD_BY_KEY[field as ImportFieldKey]?.label ?? field,
  );

  return (
    <>
      <Alert color={failed ? "yellow" : "green"} title={headline} mb="md">
        <Text size="sm">
          {progress.inserted} artwork{progress.inserted === 1 ? "" : "s"}{" "}
          {progress.inserted === 1 ? "is" : "are"} published in this catalogue.
        </Text>
        {skippedLabels.length > 0 ? (
          <Text size="sm" mt="xs">
            Skipped fields: {skippedLabels.join(", ")} — not recorded by this
            catalogue
          </Text>
        ) : null}
        {failed ? (
          <Text size="sm" mt="xs">
            {progress.rejected} row{progress.rejected === 1 ? "" : "s"} could
            not be written.
          </Text>
        ) : null}
      </Alert>
      {viewCatalogue}
    </>
  );
};

export default PdfImportStep;
