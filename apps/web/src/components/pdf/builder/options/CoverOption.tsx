import React from "react";
import { Switch } from "@mantine/core";

import type { PdfOptionGroupProps } from "./types";

/**
 * The cover switch: the first option group, and the one this slice ships.
 *
 * Later groups (fields, page size and crop, sort) are siblings of this one and
 * take the same `PdfOptionGroupProps`, so the panel composes them without
 * knowing what each decides.
 */
const CoverOption: React.FC<PdfOptionGroupProps> = ({ settings, onChange }) => (
  <Switch
    checked={settings.cover}
    onChange={(event) =>
      onChange({ ...settings, cover: event.currentTarget.checked })
    }
    label="Cover page"
    description="Print the name and description on a first page."
  />
);

export default CoverOption;
