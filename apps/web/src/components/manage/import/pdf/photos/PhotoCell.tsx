import React from "react";
import { Badge, Box, Button, Group, Stack, Text } from "@mantine/core";
import { MAX_ARTWORK_PHOTOS } from "@arcula/shared";
import type { PdfReviewPhoto } from "../pdfRowModel";
import CandidateThumbnail from "./CandidateThumbnail";

/** The drag payload, so one row's strip can tell a reorder from a move. */
const PHOTO_DRAG_TYPE = "application/x-arcula-photo";

/** How many thumbnails the table strip shows before the count takes over. */
const STRIP_LIMIT = 3;

interface PhotoCellProps {
  rowId: string;
  /** Candidate or scan entry ids in display order; index 0 is the primary. */
  photos: string[];
  photosById: Map<string, PdfReviewPhoto>;
  /** What the manage control is for, in the accessible name. */
  rowLabel: string;
  onManage: () => void;
  /** Reorder within this row: the array order is the display order. */
  onReorder: (fromIndex: number, toIndex: number) => void;
  /** A drop from another row (or the tray) appends here. */
  onMoveHere: (entryId: string) => void;
}

/**
 * The review table's non-field Photos column: the row's photos in order, the
 * first as primary, a count out of the cap, and one control that opens the
 * reorder/remove/move list.
 *
 * Native HTML5 drag reorders inside the strip and moves a photo dropped from
 * another row; every one of those actions also has a labelled button in the
 * manage list, so drag is an accelerator rather than the only way in.
 */
const PhotoCell: React.FC<PhotoCellProps> = ({
  rowId,
  photos,
  photosById,
  rowLabel,
  onManage,
  onReorder,
  onMoveHere,
}) => {
  const photoOf = (entryId: string): PdfReviewPhoto | undefined =>
    photosById.get(entryId);

  const drop = (event: React.DragEvent): void => {
    event.preventDefault();
    event.stopPropagation();
    const entryId = event.dataTransfer.getData(PHOTO_DRAG_TYPE);
    if (entryId === "") return;
    const fromIndex = photos.indexOf(entryId);
    if (fromIndex >= 0) {
      onReorder(fromIndex, photos.length - 1);
      return;
    }
    onMoveHere(entryId);
  };

  const shown = photos.slice(0, STRIP_LIMIT);

  return (
    <Stack
      gap={4}
      data-testid={`photos-cell-${rowId}`}
      data-row-id={rowId}
      onDragOver={(event) => {
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
      }}
      onDrop={drop}
    >
      <Group gap={4} wrap="nowrap" align="center">
        {shown.length === 0 ? (
          <Text size="xs" c="dimmed">
            No photos
          </Text>
        ) : null}
        {shown.map((entryId, index) => (
          <Box
            key={entryId}
            data-testid={`photo-${entryId}`}
            data-primary={index === 0 ? "true" : undefined}
            draggable
            onDragStart={(event) => {
              event.dataTransfer.setData(PHOTO_DRAG_TYPE, entryId);
              event.dataTransfer.effectAllowed = "move";
            }}
            onDragOver={(event) => {
              event.preventDefault();
              event.stopPropagation();
            }}
            onDrop={(event) => {
              event.preventDefault();
              event.stopPropagation();
              const dragged = event.dataTransfer.getData(PHOTO_DRAG_TYPE);
              if (dragged === "") return;
              const fromIndex = photos.indexOf(dragged);
              if (fromIndex < 0) {
                onMoveHere(dragged);
                return;
              }
              onReorder(fromIndex, index);
            }}
            style={{ cursor: "grab" }}
          >
            <CandidateThumbnail
              src={photoOf(entryId)?.preview ?? null}
              name={photoOf(entryId)?.name ?? "Candidate photo"}
              size={36}
            />
          </Box>
        ))}
        {photos.length > STRIP_LIMIT ? (
          <Badge size="xs" variant="light" color="gray">
            +{photos.length - STRIP_LIMIT}
          </Badge>
        ) : null}
      </Group>
      <Group gap="xs" align="center" wrap="nowrap">
        <Badge
          size="xs"
          variant="light"
          data-testid={`photo-count-${rowId}`}
          aria-label={`${photos.length} of ${MAX_ARTWORK_PHOTOS} photos`}
        >
          {photos.length} of {MAX_ARTWORK_PHOTOS}
        </Badge>
        <Button
          variant="subtle"
          size="compact-xs"
          px={4}
          onClick={onManage}
          aria-label={`Manage photos for ${rowLabel}`}
        >
          Manage
        </Button>
      </Group>
    </Stack>
  );
};

export default PhotoCell;
