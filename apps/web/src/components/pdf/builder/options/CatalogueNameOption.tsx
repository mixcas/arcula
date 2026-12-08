import React from "react";
import { Switch } from "@mantine/core";

import type { PdfOptionGroupProps } from "./types";

/**
 * The Selection-only credit: print the source Catalogue's name beside the
 * Selection's, on the cover and in every page header.
 *
 * A Catalogue has no second name, so the Catalogue builder never renders this
 * switch; the resolver forces the flag off for that kind regardless.
 */
const CatalogueNameOption: React.FC<PdfOptionGroupProps> = ({
  settings,
  onChange,
}) => (
  <Switch
    checked={settings.includeCatalogueName}
    onChange={(event) =>
      onChange({
        ...settings,
        includeCatalogueName: event.currentTarget.checked,
      })
    }
    label="Catalogue's name"
    description="Include the Catalogue's name alongside the Selection's name."
  />
);

export default CatalogueNameOption;
