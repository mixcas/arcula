import React from "react";
import {
  Badge,
  Box,
  Button,
  Divider,
  Group,
  ScrollArea,
  Stack,
  Text,
} from "@mantine/core";

import type { PdfSettings, Timestamp } from "@arcula/shared";

import CoverOption from "./options/CoverOption";
import { PDF_BUILDER_HEIGHT } from "./pdfBuilderHeight";

export interface PdfBuilderPanelLabels {
  heading: string;
  save: string;
  reset: string;
  saved: (at: string) => string;
  publicNote: string;
}

export interface PdfBuilderPanelProps {
  settings: PdfSettings;
  onChange: (next: PdfSettings) => void;
  dirty: boolean;
  saving: boolean;
  error: string | null;
  savedAt?: Timestamp;
  labels: PdfBuilderPanelLabels;
  onSave: () => void;
  onReset: () => void;
  /** Later option groups are siblings of the cover, in this slot. */
  children?: React.ReactNode;
}

const savedTime = (at: Timestamp): string =>
  new Intl.DateTimeFormat(undefined, {
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(at.seconds * 1000 + at.nanoseconds / 1e6));

/**
 * The options panel every builder shows: the action area first, then the
 * option groups.
 *
 * The actions sit at the top so Save and Reset are reachable without scrolling
 * through the preview or the options below them; on a narrow screen the panel
 * follows the viewer, and the draft's state still reads first.
 */
const PdfBuilderPanel: React.FC<PdfBuilderPanelProps> = ({
  settings,
  onChange,
  dirty,
  saving,
  error,
  savedAt,
  labels,
  onSave,
  onReset,
  children,
}) => (
  <Box
    data-testid="pdf-builder-panel"
    w={{ base: "100%", md: 360 }}
    style={{
      flexShrink: 0,
      height: PDF_BUILDER_HEIGHT,
      display: "flex",
      flexDirection: "column",
    }}
  >
    <Stack gap="md" style={{ flex: 1, minHeight: 0 }}>
      <Group justify="space-between" wrap="nowrap">
        <Text fw={500}>{labels.heading}</Text>
        {dirty ? (
          <Badge color="yellow" variant="light">
            Unsaved changes
          </Badge>
        ) : null}
      </Group>

      <Group grow>
        <Button onClick={onSave} disabled={!dirty || saving} loading={saving}>
          {labels.save}
        </Button>
        <Button variant="default" onClick={onReset} disabled={saving}>
          {labels.reset}
        </Button>
      </Group>

      {savedAt ? (
        <Text size="sm" c="dimmed" data-testid="pdf-saved-at">
          {labels.saved(savedTime(savedAt))}
        </Text>
      ) : null}
      {error ? (
        <Text size="sm" c="red" role="alert">
          {error}
        </Text>
      ) : null}

      <Divider />

      {/* The heading and the actions stay put; only the options scroll. */}
      <ScrollArea
        style={{ flex: 1, minHeight: 0 }}
        type="auto"
        offsetScrollbars
      >
        <Stack gap="md" pr="xs">
          <CoverOption settings={settings} onChange={onChange} />
          {children}
        </Stack>
      </ScrollArea>
    </Stack>
  </Box>
);

export default PdfBuilderPanel;
