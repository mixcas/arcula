import React from "react";
import { Switch } from "@mantine/core";

import type { PdfOptionGroupProps } from "./types";

/**
 * The cover switch: one option group among the panel's siblings.
 *
 * Every group takes the same `PdfOptionGroupProps`, so the panel composes them
 * without knowing what each decides.
 */
const CoverOption: React.FC<PdfOptionGroupProps> = ({ settings, onChange }) => (
  <Switch
    checked={settings.cover}
    onChange={(event) =>
      onChange({ ...settings, cover: event.currentTarget.checked })
    }
    label="Cover page"
  />
);

export default CoverOption;
