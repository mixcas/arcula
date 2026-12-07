import React, { useEffect, useRef, useState } from "react";
import { ActionIcon, Center, Group, Loader, Stack, Text } from "@mantine/core";
import { CaretLeft, CaretRight } from "@phosphor-icons/react";
import { pdf } from "@react-pdf/renderer";
import { GlobalWorkerOptions, getDocument } from "pdfjs-dist";
import type {
  PDFDocumentLoadingTask,
  PDFDocumentProxy,
  RenderTask,
} from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";

// The pdf.js worker ships with the parser the importer already uses; Vite
// turns the `?url` import into an asset URL the browser can load.
GlobalWorkerOptions.workerSrc = workerUrl;

/**
 * PROTOTYPE: turn the generated PDF into one whole page at a time.
 *
 * react-pdf produces the file; pdf.js paints the current page into a canvas
 * that is always fitted to the stage, and a pager moves between pages. The
 * document is still the one `CataloguePdf` — only the surface changed.
 */

/** Breathing room around the page inside the stage. */
const STAGE_PADDING = 24;

interface PdfPagerProps {
  blob: Blob;
}

const PdfPager: React.FC<PdfPagerProps> = ({ blob }) => {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null);
  const [pageCount, setPageCount] = useState(0);
  const [page, setPage] = useState(1);
  const [stage, setStage] = useState({ width: 0, height: 0 });
  const [failed, setFailed] = useState(false);
  /** A new blob is being parsed; the old document must not paint meanwhile. */
  const reloadingRef = useRef(true);

  // One parse per rendered draft. The loading task owns the worker, so the
  // task — not the document proxy — is what gets destroyed when the draft
  // changes or the page unmounts.
  useEffect(() => {
    let cancelled = false;
    let task: PDFDocumentLoadingTask | null = null;
    reloadingRef.current = true;

    void (async () => {
      try {
        const data = new Uint8Array(await blob.arrayBuffer());
        if (cancelled) {
          return;
        }
        // Stop painting the old document: its task is about to be destroyed,
        // and the canvas keeps its last page until the new one is ready.
        setPdf(null);
        setFailed(false);
        task = getDocument({ data });
        const loaded = await task.promise;
        if (cancelled) {
          return;
        }
        setPdf(loaded);
        setPageCount(loaded.numPages);
        setPage((current) => Math.min(Math.max(1, current), loaded.numPages));
        reloadingRef.current = false;
      } catch (cause) {
        if (!cancelled) {
          console.error("the preview PDF could not be read", cause);
          setFailed(true);
          reloadingRef.current = false;
        }
      }
    })();

    return () => {
      cancelled = true;
      void task?.destroy();
    };
  }, [blob]);

  // The stage's own size drives the fit, so a window resize keeps the whole
  // page visible rather than cropping or scrolling it.
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) {
      return;
    }
    const measure = (): void =>
      setStage({ width: stage.clientWidth, height: stage.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(stage);
    return () => observer.disconnect();
  }, []);

  // Paint the current page, fitted to both the stage's width and height.
  useEffect(() => {
    if (!pdf || stage.width === 0 || stage.height === 0) {
      return;
    }
    let cancelled = false;
    let task: RenderTask | null = null;

    void (async () => {
      try {
        const pdfPage = await pdf.getPage(page);
        if (cancelled) {
          return;
        }
        const base = pdfPage.getViewport({ scale: 1 });
        const scale = Math.min(
          (stage.width - STAGE_PADDING * 2) / base.width,
          (stage.height - STAGE_PADDING * 2) / base.height,
        );
        if (!(scale > 0)) {
          return;
        }
        const viewport = pdfPage.getViewport({
          scale: scale * window.devicePixelRatio,
        });
        const canvas = canvasRef.current;
        if (!canvas) {
          return;
        }
        canvas.width = Math.floor(viewport.width);
        canvas.height = Math.floor(viewport.height);
        canvas.style.width = `${(base.width * scale).toFixed(2)}px`;
        canvas.style.height = `${(base.height * scale).toFixed(2)}px`;
        task = pdfPage.render({ canvas, viewport });
        await task.promise;
        if (!cancelled) {
          setFailed(false);
        }
      } catch (cause) {
        // A superseded paint is cancelled deliberately; anything else is a
        // broken preview, which is not the document's failure.
        if (
          !cancelled &&
          !reloadingRef.current &&
          !(
            cause instanceof Error &&
            cause.name === "RenderingCancelledException"
          )
        ) {
          console.error("the preview page could not be painted", cause);
          setFailed(true);
        }
      }
    })();

    return () => {
      cancelled = true;
      task?.cancel();
    };
  }, [pdf, page, stage]);

  const go = (delta: number): void =>
    setPage((current) =>
      Math.min(Math.max(1, current + delta), Math.max(1, pageCount)),
    );

  return (
    <Stack gap={0} style={{ height: "100%", minHeight: 0 }}>
      <div
        ref={stageRef}
        data-testid="pdf-page-stage"
        style={{
          flex: 1,
          minHeight: 0,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          overflow: "hidden",
          padding: STAGE_PADDING,
        }}
      >
        {failed ? (
          <Text c="red" size="sm">
            The preview could not be painted.
          </Text>
        ) : (
          <canvas
            ref={canvasRef}
            data-testid="pdf-page"
            style={{
              display: "block",
              background: "#ffffff",
              boxShadow: "0 2px 10px rgba(0, 0, 0, 0.22)",
              maxWidth: "100%",
              maxHeight: "100%",
            }}
          />
        )}
      </div>

      <Group justify="center" gap="sm" py={8} wrap="nowrap">
        <ActionIcon
          variant="subtle"
          size="lg"
          aria-label="Previous page"
          disabled={page <= 1}
          onClick={() => go(-1)}
        >
          <CaretLeft size={18} />
        </ActionIcon>
        <Text size="sm" c="dimmed" data-testid="pdf-page-indicator">
          {page} / {Math.max(1, pageCount)}
        </Text>
        <ActionIcon
          variant="subtle"
          size="lg"
          aria-label="Next page"
          disabled={page >= pageCount}
          onClick={() => go(1)}
        >
          <CaretRight size={18} />
        </ActionIcon>
      </Group>
    </Stack>
  );
};

interface PdfCanvasPreviewProps {
  documentElement: React.ReactElement;
}

const PdfCanvasPreview: React.FC<PdfCanvasPreviewProps> = ({
  documentElement,
}) => {
  const [blob, setBlob] = useState<Blob | null>(null);
  const [failed, setFailed] = useState(false);

  // Render the draft to a blob. The pager stays mounted across renders, so
  // the current page survives a setting change; only the bytes are replaced.
  useEffect(() => {
    let cancelled = false;
    void pdf(documentElement as Parameters<typeof pdf>[0])
      .toBlob()
      .then((next) => {
        if (!cancelled) {
          setFailed(false);
          setBlob(next);
        }
      })
      .catch((cause) => {
        if (!cancelled) {
          console.error("the preview PDF could not be rendered", cause);
          setFailed(true);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [documentElement]);

  if (failed && blob === null) {
    return (
      <Center h="100%">
        <Text c="red" size="sm">
          The preview could not be rendered.
        </Text>
      </Center>
    );
  }

  if (blob === null) {
    return (
      <Center h="100%">
        <Stack align="center" gap="xs">
          <Loader size="sm" />
          <Text size="sm" c="dimmed">
            Rendering…
          </Text>
        </Stack>
      </Center>
    );
  }

  return <PdfPager blob={blob} />;
};

export default PdfCanvasPreview;
