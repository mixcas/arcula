import React from "react";
import { Select } from "@mantine/core";

interface MovePhotoSelectProps {
  /** The photo's name, for the control's accessible name. */
  photoName: string;
  /** rowId -> the work's title (or `Row N` for an untitled row). */
  rowLabels: Map<string, string>;
  /** Exclude the photo's current row from the choices. */
  currentRowId?: string;
  onMove: (rowId: string) => void;
  /** Shown when there is nowhere to move the photo. */
  emptyLabel?: string;
}

/**
 * The move target control: one searchable Select per photo.
 *
 * A Menu with a growing list of artwork titles is neither scrollable nor
 * searchable in practice; a Select gives the dropdown its own scroll area and
 * filters as the member types. The value stays null — choosing an option is an
 * action, not a stored selection — so a refused move leaves the placeholder
 * rather than a stale title.
 */
const MovePhotoSelect: React.FC<MovePhotoSelectProps> = ({
  photoName,
  rowLabels,
  currentRowId,
  onMove,
  emptyLabel = "No other rows in this import",
}) => {
  const data = [...rowLabels.entries()]
    .filter(([rowId]) => rowId !== currentRowId)
    .map(([value, label]) => ({ value, label }));

  return (
    <Select
      data={data}
      value={null}
      onChange={(rowId) => {
        if (rowId !== null) onMove(rowId);
      }}
      placeholder={data.length === 0 ? emptyLabel : "Move to…"}
      searchable
      clearable={false}
      nothingFoundMessage="No artwork matches"
      disabled={data.length === 0}
      size="xs"
      w={220}
      aria-label={`Move ${photoName} to an artwork`}
      comboboxProps={{ withinPortal: true }}
    />
  );
};

export default MovePhotoSelect;
