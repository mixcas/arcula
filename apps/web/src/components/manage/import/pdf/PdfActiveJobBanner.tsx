import React from "react";
import { Alert, Button, Group, Text } from "@mantine/core";
import type { PdfImportRead } from "@arcula/shared";
import { jobStatusLabel } from "./jobPhase";

interface PdfActiveJobBannerProps {
  job: PdfImportRead;
  /**
   * The bare route names no job, so Resume navigates to it. An uploading job
   * the address already names is open: re-picking the PDF is the resume, and
   * the button would only navigate to where the member already stands.
   */
  resumable: boolean;
  onResume?: () => void;
  onDiscard: () => void;
  /** Discard is hidden while the API would refuse it (`confirming`). */
  discardable: boolean;
  discarding: boolean;
}

/**
 * The non-blocking unfinished-import banner.
 *
 * It names the file and its phase, never a generic "there is an import", so a
 * member returning the next day can recognise the document before choosing
 * Resume or Discard. It sits above the dropzone rather than replacing it: the
 * source PDF was never stored, so an uploading job can only continue by
 * re-picking it.
 */
const PdfActiveJobBanner: React.FC<PdfActiveJobBannerProps> = ({
  job,
  resumable,
  onResume,
  onDiscard,
  discardable,
  discarding,
}) => (
  <Alert
    color="blue"
    mb="md"
    title={resumable ? "You have an unfinished import" : "Continue this import"}
  >
    <Text size="sm">
      <b>{job.fileName}</b> is {jobStatusLabel(job.status)}.{" "}
      {resumable
        ? "Resume it, or discard it and start over."
        : "Choose the same PDF to continue, or discard it and start over."}
    </Text>
    <Group mt="sm" gap="sm">
      {resumable && onResume ? (
        <Button onClick={onResume}>Resume</Button>
      ) : null}
      {discardable ? (
        <Button
          variant="default"
          color="red"
          onClick={onDiscard}
          disabled={discarding}
          loading={discarding}
        >
          Discard &amp; start over
        </Button>
      ) : null}
    </Group>
  </Alert>
);

export default PdfActiveJobBanner;
