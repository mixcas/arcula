import React from "react";
import { Alert, Anchor, Group, Text } from "@mantine/core";
import { Dropzone } from "@mantine/dropzone";
import { MAX_PDF_IMPORT_BYTES, MAX_PDF_IMPORT_PAGES } from "@arcula/shared";
import { pdfRejectionMessage } from "../pdfLimits";

interface PdfFileStepProps {
  fileName: string | null;
  /**
   * An uploading job is waiting for its source PDF again; the file must be
   * the same one, not another document for the same job.
   */
  continuing?: boolean;
  /** The refusal or failure currently shown above the dropzone. */
  error: string | null;
  onFile: (file: File) => void;
  onReject: (message: string) => void;
}

/**
 * Stepper step 1: choose the source PDF.
 *
 * Nothing leaves the tab here. The dropzone refuses a non-PDF and anything over
 * 350 MB before the file is read at all; the 150-page ceiling is judged in the
 * read step as soon as the page count exists, still before a job is created.
 * The notice beside the dropzone is the one place the product says that the
 * document's text and page images go to OpenAI through OpenRouter.
 */
const PdfFileStep: React.FC<PdfFileStepProps> = ({
  fileName,
  continuing = false,
  error,
  onFile,
  onReject,
}) => (
  <>
    <Dropzone
      onDrop={(files) => {
        const file = files[0];
        if (file) onFile(file);
      }}
      onReject={(rejections) => onReject(pdfRejectionMessage(rejections))}
      accept={{ "application/pdf": [".pdf"] }}
      maxSize={MAX_PDF_IMPORT_BYTES}
      multiple={false}
    >
      <Group
        justify="center"
        gap="xl"
        mih={120}
        style={{ pointerEvents: "none" }}
      >
        <div>
          <Text size="xl" inline>
            {continuing
              ? "Choose the same PDF to continue"
              : fileName
                ? "Choose another PDF"
                : "Drag a PDF here or click to select"}
          </Text>
          <Text size="sm" c="dimmed" inline mt={7}>
            Up to {MAX_PDF_IMPORT_PAGES} pages and{" "}
            {MAX_PDF_IMPORT_BYTES / (1024 * 1024)} MB. The file is read in this
            tab — the PDF itself is never uploaded. Reading starts as soon as
            you choose a file.
          </Text>
        </div>
      </Group>
    </Dropzone>

    {error ? (
      <Alert color="red" mt="md" title="This PDF cannot be imported">
        <Text size="sm">{error}</Text>
      </Alert>
    ) : null}

    <Text size="sm" c="dimmed" mt="md">
      The document’s text and page images are sent to OpenAI through OpenRouter
      to read the artwork details.{" "}
      <Anchor
        href="https://openai.com/policies/privacy-policy/"
        target="_blank"
        rel="noreferrer"
      >
        Read OpenAI’s privacy policy
      </Anchor>
      .
    </Text>
  </>
);

export default PdfFileStep;
