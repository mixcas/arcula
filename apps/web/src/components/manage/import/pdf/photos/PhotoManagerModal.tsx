import React from "react";
import {
  ActionIcon,
  Badge,
  Divider,
  Group,
  Modal,
  Stack,
  Text,
  Tooltip,
} from "@mantine/core";
import { IconArrowDown, IconArrowUp, IconTrash } from "@tabler/icons-react";
import { MAX_ARTWORK_PHOTOS } from "@arcula/shared";
import type { PdfReviewPhoto } from "../pdfRowModel";
import CandidateThumbnail from "./CandidateThumbnail";
import MovePhotoSelect from "./MovePhotoSelect";

interface PhotoManagerModalProps {
  opened: boolean;
  onClose: () => void;
  /** The row whose photos are being ordered; null while closed. */
  row: { rowId: string; photos: string[] } | null;
  /** What each row is called in the move menu. */
  rowLabels: Map<string, string>;
  photosById: Map<string, PdfReviewPhoto>;
  onReorder: (fromIndex: number, toIndex: number) => void;
  onMoveToRow: (entryId: string, toRowId: string) => void;
  onRemove: (entryId: string) => void;
}

/**
 * One row's ordered photos, with the three moves the review offers.
 *
 * The list is the confirm payload's order: index 0 is the primary photo, the
 * up/down controls change it, remove returns the photo to the tray, and the
 * exchange menu moves it to another artwork. Everything is a button with a
 * name that includes the photo, so the list works without drag.
 */
const PhotoManagerModal: React.FC<PhotoManagerModalProps> = ({
  opened,
  onClose,
  row,
  rowLabels,
  photosById,
  onReorder,
  onMoveToRow,
  onRemove,
}) => {
  const photos = row?.photos ?? [];
  const label =
    row === null
      ? "this artwork"
      : (rowLabels.get(row.rowId) ?? "this artwork");
  return (
    <Modal
      opened={opened}
      onClose={onClose}
      title={`Photos on ${label}`}
      size="lg"
    >
      {photos.length === 0 ? (
        <Text size="sm" c="dimmed">
          No photos on this artwork yet. Move one from Unassigned photos.
        </Text>
      ) : (
        <Stack gap="sm">
          <Text size="sm" c="dimmed">
            The first photo is the primary. An artwork keeps up to{" "}
            {MAX_ARTWORK_PHOTOS} photos.
          </Text>
          {photos.map((entryId, index) => {
            const photo = photosById.get(entryId);
            const name = photo?.name ?? "Candidate photo";
            return (
              <React.Fragment key={entryId}>
                {index > 0 ? <Divider /> : null}
                <Group
                  justify="space-between"
                  wrap="nowrap"
                  align="center"
                  data-testid={`manage-photo-${entryId}`}
                >
                  <Group gap="sm" wrap="nowrap" align="center">
                    <CandidateThumbnail
                      src={photo?.preview ?? null}
                      name={name}
                      size={56}
                    />
                    <Stack gap={2}>
                      <Text size="sm">{name}</Text>
                      <Group gap={4}>
                        <Badge size="xs" variant="light" color="gray">
                          Page {photo?.page ?? "?"}
                        </Badge>
                        {photo?.scan ? (
                          <Badge size="xs" variant="light" color="blue">
                            Scanned page
                          </Badge>
                        ) : null}
                        {index === 0 ? (
                          <Badge size="xs" variant="light" color="blue">
                            Primary
                          </Badge>
                        ) : null}
                      </Group>
                    </Stack>
                  </Group>
                  <Group gap={4} wrap="nowrap">
                    <Tooltip label="Move up">
                      <ActionIcon
                        variant="subtle"
                        aria-label={`Move ${name} up`}
                        disabled={index === 0}
                        onClick={() => onReorder(index, index - 1)}
                      >
                        <IconArrowUp size={16} />
                      </ActionIcon>
                    </Tooltip>
                    <Tooltip label="Move down">
                      <ActionIcon
                        variant="subtle"
                        aria-label={`Move ${name} down`}
                        disabled={index === photos.length - 1}
                        onClick={() => onReorder(index, index + 1)}
                      >
                        <IconArrowDown size={16} />
                      </ActionIcon>
                    </Tooltip>
                    <MovePhotoSelect
                      photoName={name}
                      rowLabels={rowLabels}
                      currentRowId={row?.rowId}
                      onMove={(rowId) => onMoveToRow(entryId, rowId)}
                    />
                    <Tooltip label="Remove from this artwork">
                      <ActionIcon
                        variant="subtle"
                        color="red"
                        aria-label={`Remove ${name}`}
                        onClick={() => onRemove(entryId)}
                      >
                        <IconTrash size={16} />
                      </ActionIcon>
                    </Tooltip>
                  </Group>
                </Group>
              </React.Fragment>
            );
          })}
        </Stack>
      )}
    </Modal>
  );
};

export default PhotoManagerModal;
