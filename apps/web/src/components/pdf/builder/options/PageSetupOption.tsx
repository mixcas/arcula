import React from "react";
import { SegmentedControl, Stack, Text } from "@mantine/core";

import type { PdfOptionGroupProps } from "./types";

/**
 * The page setup group: the portrait page size and how a photo fills its box.
 *
 * Both settings are plain draft writes, so the preview follows a click the same
 * way it follows every other option. Landscape is deliberately absent: the
 * measured layout is portrait, and v1 keeps that promise.
 */
const PageSetupOption: React.FC<PdfOptionGroupProps> = ({
  settings,
  onChange,
}) => (
  <Stack gap="md">
    <Stack gap={6}>
      <Text size="sm" fw={500}>
        Page size
      </Text>
      <SegmentedControl
        fullWidth
        name="pdf-page-size"
        value={settings.pageSize}
        onChange={(value) => onChange({ ...settings, pageSize: value })}
        data={[
          { label: "Letter", value: "letter" },
          { label: "A4", value: "a4" },
        ]}
      />
    </Stack>

    <Stack gap={6}>
      <Text size="sm" fw={500}>
        Photo fit
      </Text>
      <SegmentedControl
        fullWidth
        name="pdf-crop"
        value={settings.crop}
        onChange={(value) => onChange({ ...settings, crop: value })}
        data={[
          { label: "Contain", value: "contain" },
          { label: "Cover", value: "cover" },
        ]}
      />
      <Text size="xs" c="dimmed">
        Contain shows the whole photo; Cover fills the box and crops the
        overflow.
      </Text>
    </Stack>
  </Stack>
);

export default PageSetupOption;
