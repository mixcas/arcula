/**
 * The finished PDF, filling the window under the app's fixed bar.
 *
 * This is the desktop viewer's body: one `iframe` with no frame border, sized
 * to the window less the bar and the shell's padding, so the page itself does
 * not scroll and the document scrolls inside its frame. Both viewers drop that
 * padding and the container's gutter in this state, so the subtraction
 * resolves to zero and the frame reaches the window's edges. The browser's own
 * PDF viewer sits inside it; the app's bar above carries the summary,
 * **Download** and **Open PDF**.
 *
 * It is shared by the Catalogue and the Selection viewers, which differ only
 * in the frame's accessible title and the words of the empty-document line.
 *
 * The height is applied through `style`, never the `h` prop: Mantine parses
 * style-prop values and rewrites every number as a length, so the `2 *` below
 * would arrive at the browser as `calc(2px …) * var(…)`. That product is
 * invalid, the whole `max()` with it, and a preview with no height is the
 * iframe's default 150 px — the strip this page used to show. A `style` value
 * is passed through as written.
 */

import React from "react";
import { Box, Stack } from "@mantine/core";

import { APP_HEADER_HEIGHT } from "@/components/layout/HeaderBar";

/** The floor a short window keeps: the frame never collapses to a strip. */
const PREVIEW_MIN_HEIGHT = 360;

const PREVIEW_HEIGHT = `max(${PREVIEW_MIN_HEIGHT}px, calc(100dvh - ${APP_HEADER_HEIGHT}px - 2 * var(--app-shell-padding)))`;

interface DesktopPdfDocumentProps {
  /** The frame's accessible title: **Catalogue PDF** or **Selection PDF**. */
  title: string;
  /** The finished file's blob URL. */
  src: string;
  /** The line above the frame when the document is empty; nothing otherwise. */
  emptyNotice?: React.ReactNode;
}

const DesktopPdfDocument: React.FC<DesktopPdfDocumentProps> = ({
  title,
  src,
  emptyNotice,
}) => (
  <Stack gap="xs" style={{ height: PREVIEW_HEIGHT }}>
    {emptyNotice ? (
      // Everything else is flush with the window, so the one line that says
      // the document is empty carries its own gutter.
      <Box px="md" pt="md">
        {emptyNotice}
      </Box>
    ) : null}
    <iframe
      title={title}
      src={src}
      style={{
        flex: 1,
        minHeight: 0,
        width: "100%",
        border: 0,
      }}
    />
  </Stack>
);

export default DesktopPdfDocument;
