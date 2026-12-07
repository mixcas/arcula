import React from "react";
import { Alert, Checkbox, Stack, Text } from "@mantine/core";

import {
  ARTWORK_FIELD_KEYS,
  ARTWORK_FIELD_LABELS,
  PDF_MONEY_FIELDS,
  isPdfMoneyField,
  type ArtworkFieldKey,
  type ArtworkFieldStates,
  type PdfSettings,
} from "@arcula/shared";

import type { PdfOptionGroupProps } from "./types";

export interface FieldsOptionProps extends PdfOptionGroupProps {
  /** What the source Catalogue records, resolved from its Kind. */
  sourceEnabled: ArtworkFieldStates;
  /** Whether the public PDF can be reached by anyone with the link. */
  isPublic: boolean;
}

/**
 * The one sparse change a tick makes: the entry is dropped when it merely
 * restates the resolver's default (`!isMoneyField`), and stored otherwise.
 *
 * Every other key is copied across untouched, so a choice for a field the
 * Catalogue currently disables survives a save and returns with the source.
 */
function withField(
  settings: PdfSettings,
  field: ArtworkFieldKey,
  checked: boolean,
): PdfSettings {
  const fields = { ...settings.fields };
  if (checked === !isPdfMoneyField(field)) {
    delete fields[field];
  } else {
    fields[field] = checked;
  }
  return { ...settings, fields };
}

/**
 * Which fields the PDF prints: the source Catalogue's recorded fields, in the
 * registry's order, plus the two fixed rows that are never a choice.
 *
 * A field the source disables is absent, so the panel can never offer a field
 * the Catalogue does not record. Title and Artist name print on every document
 * and stay checked and disabled. Money starts off, and ticking it on a public
 * entity raises the warning that the shared link will carry the value.
 */
const FieldsOption: React.FC<FieldsOptionProps> = ({
  settings,
  onChange,
  sourceEnabled,
  isPublic,
}) => {
  const priceVisible = PDF_MONEY_FIELDS.some(
    (field) => sourceEnabled[field] && (settings.fields[field] ?? false),
  );

  return (
    <Stack gap="xs">
      <Text fw={500}>Fields</Text>
      <Checkbox checked disabled label="Title" />
      <Checkbox checked disabled label="Artist name" />
      {ARTWORK_FIELD_KEYS.filter((field) => sourceEnabled[field]).map(
        (field) => (
          <Checkbox
            key={field}
            label={ARTWORK_FIELD_LABELS[field]}
            checked={settings.fields[field] ?? !isPdfMoneyField(field)}
            onChange={(event) =>
              onChange(withField(settings, field, event.currentTarget.checked))
            }
          />
        ),
      )}
      {isPublic && priceVisible ? (
        <Alert
          color="orange"
          title="Prices are public"
          data-testid="pdf-price-warning"
        >
          Anyone with the link to the public PDF can see these values.
        </Alert>
      ) : null}
    </Stack>
  );
};

export default FieldsOption;
