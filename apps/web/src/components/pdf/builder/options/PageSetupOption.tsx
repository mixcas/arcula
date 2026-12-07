import React from "react";
import { Radio, Stack } from "@mantine/core";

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
    <Radio.Group
      name="pdf-page-size"
      label="Page size"
      value={settings.pageSize}
      onChange={(value) => onChange({ ...settings, pageSize: value })}
    >
      <Stack gap="xs" mt="xs">
        <Radio value="letter" label="Letter" />
        <Radio value="a4" label="A4" />
      </Stack>
    </Radio.Group>

    <Radio.Group
      name="pdf-crop"
      label="Photo fit"
      value={settings.crop}
      onChange={(value) => onChange({ ...settings, crop: value })}
    >
      <Stack gap="xs" mt="xs">
        <Radio
          value="contain"
          label="Contain"
          description="Show the whole photo in its box."
        />
        <Radio
          value="cover"
          label="Cover"
          description="Fill the box and crop the overflow."
        />
      </Stack>
    </Radio.Group>
  </Stack>
);

export default PageSetupOption;
