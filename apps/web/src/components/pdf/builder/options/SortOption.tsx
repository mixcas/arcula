import React from "react";
import { Radio, Stack } from "@mantine/core";

import { PDF_CATALOGUE_SORTS, type PdfSort } from "@arcula/shared";

import type { PdfOptionGroupProps } from "./types";

/** The Catalogue's four orders, as the member reads them. */
const SORT_LABELS: Partial<Record<PdfSort, string>> = {
  "artist-title": "Artist, then title",
  title: "Title",
  "date-desc": "Date of creation, newest first",
  "date-asc": "Date of creation, oldest first",
};

export interface SortOptionProps extends PdfOptionGroupProps {
  /**
   * The orders this document offers, in display order.
   *
   * It defaults to the Catalogue's four. A Selection passes its own vocabulary
   * (which adds `position`) in #478, together with a label for every order.
   */
  sorts?: readonly PdfSort[];
  /** Overrides or extends the default labels, keyed by the stored order. */
  labels?: Partial<Record<PdfSort, string>>;
}

/**
 * The sort control: one radio group, the whole draft and its setter.
 *
 * The setting is the only source of the chosen order, so the preview follows a
 * click immediately. The vocabulary comes from the settings contract; the
 * Catalogue offers no `position`, because that is a Selection's curator order.
 */
const SortOption: React.FC<SortOptionProps> = ({
  settings,
  onChange,
  sorts = PDF_CATALOGUE_SORTS,
  labels,
}) => {
  const copy = { ...SORT_LABELS, ...labels };

  return (
    <Radio.Group
      name="pdf-sort"
      label="Sort order"
      value={settings.sort}
      onChange={(value) => onChange({ ...settings, sort: value })}
    >
      <Stack gap="xs" mt="xs">
        {sorts.map((sort) => (
          <Radio key={sort} value={sort} label={copy[sort] ?? sort} />
        ))}
      </Stack>
    </Radio.Group>
  );
};

export default SortOption;
