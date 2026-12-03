import React from "react";
import { Alert, Button, Card, Group, Stack, Text } from "@mantine/core";
import type { PdfImportRead } from "@arcula/shared";
import Progress from "@/components/Progress";

export type PdfReadPhase =
  "extracting" | "creating" | "uploading" | "analyzing" | "error";

interface PdfReadStepProps {
  phase: PdfReadPhase;
  /** Browser extraction progress: the page being read, 1-based. */
  extraction: {
    page: number;
    pageCount: number;
    candidates: number;
  } | null;
  /** The server-side job once it exists. */
  job: PdfImportRead | null;
  error: string | null;
  onBack: () => void;
}

/**
 * Stepper step 2: the two reading phases.
 *
 * First the browser reads the document in its worker, page by page. Then the
 * server analyses the transcript in 20-page chunks, and this step polls the
 * job to say which range is being read. Neither phase moves the stepper
 * forward by itself: only a finished analysis and a `ready` job advance.
 */
const PdfReadStep: React.FC<PdfReadStepProps> = ({
  phase,
  extraction,
  job,
  error,
  onBack,
}) => {
  if (phase === "error") {
    return (
      <>
        <Alert color="red" title="This PDF could not be read">
          <Text size="sm">{error}</Text>
        </Alert>
        <Group justify="space-between" mt="xl">
          <Button variant="outline" onClick={onBack}>
            Back
          </Button>
          <div />
        </Group>
      </>
    );
  }

  if (phase === "extracting") {
    const page = extraction?.page ?? 0;
    const pageCount = extraction?.pageCount ?? 0;
    const candidates = extraction?.candidates ?? 0;
    const known = pageCount > 0;
    return (
      <>
        <Card shadow="sm" p="lg">
          <Text fw={600} mb="xs">
            {known
              ? `Reading page ${page} of ${pageCount} · ${candidates} candidate photo${candidates === 1 ? "" : "s"}…`
              : "Opening the document…"}
          </Text>
          <Progress
            value={known && pageCount > 0 ? (page / pageCount) * 100 : 50}
            animated
            mb="sm"
            aria-label="Reading document"
          />
          <Text size="sm" c="dimmed">
            The PDF is read in this tab. Nothing has been uploaded yet.
          </Text>
        </Card>
        <Group justify="flex-start" mt="xl">
          <Button variant="outline" onClick={onBack}>
            Back
          </Button>
        </Group>
      </>
    );
  }

  if (phase === "creating") {
    return (
      <>
        <Card shadow="sm" p="lg">
          <Text fw={600} mb="xs">
            Starting the import…
          </Text>
          <Progress
            value={50}
            animated
            mb="sm"
            aria-label="Starting the import"
          />
          <Text size="sm" c="dimmed">
            Sending the document’s text and page images, not the PDF.
          </Text>
        </Card>
        <Group justify="flex-start" mt="xl">
          <Button variant="outline" onClick={onBack}>
            Back
          </Button>
        </Group>
      </>
    );
  }

  if (phase === "uploading") {
    const candidates = extraction?.candidates ?? 0;
    return (
      <>
        <Card shadow="sm" p="lg">
          <Text fw={600} mb="xs">
            {candidates === 0
              ? "Preparing the import…"
              : `Sending ${candidates} candidate photo${candidates === 1 ? "" : "s"}…`}
          </Text>
          <Progress value={50} animated mb="sm" aria-label="Sending photos" />
          <Text size="sm" c="dimmed">
            The text and page images are already sent. The photos follow to this
            import’s own staging area.
          </Text>
        </Card>
        <Group justify="flex-start" mt="xl">
          <Button variant="outline" onClick={onBack}>
            Back
          </Button>
        </Group>
      </>
    );
  }

  const chunks = job?.chunks ?? [];
  const done = chunks.filter((chunk) => chunk.status !== "pending").length;
  const pending = chunks.find((chunk) => chunk.status === "pending");
  const pageCount = job?.pageCount ?? 0;

  return (
    <>
      <Card shadow="sm" p="lg">
        <Stack gap="xs">
          <Text fw={600}>
            {pending
              ? `Reading details: pages ${pending.fromPage}–${pending.toPage} of ${pageCount}…`
              : "Reading details…"}
          </Text>
          <Progress
            value={chunks.length > 0 ? (done / chunks.length) * 100 : 50}
            animated
            aria-label="Reading details"
          />
          <Text size="sm" c="dimmed">
            {done} of {chunks.length} page range{chunks.length === 1 ? "" : "s"}{" "}
            read.
          </Text>
        </Stack>
      </Card>
      <Group justify="flex-start" mt="xl">
        <Button variant="outline" onClick={onBack}>
          Back
        </Button>
      </Group>
    </>
  );
};

export default PdfReadStep;
