import React from "react";
import {
  Badge,
  Button,
  Divider,
  Group,
  Menu,
  Modal,
  ScrollArea,
  Stack,
  Text,
} from "@mantine/core";
import {
  IconArrowsExchange,
  IconPhotoOff,
  IconPhotoPlus,
} from "@tabler/icons-react";
import type { PdfReviewPhoto } from "../pdfRowModel";
import CandidateThumbnail from "./CandidateThumbnail";

interface CandidateTrayProps {
  opened: boolean;
  onClose: () => void;
  /** Every catalog photo no row holds: candidates, then scans by page. */
  photos: PdfReviewPhoto[];
  /** What each row is called in the move menu. */
  rowLabels: Map<string, string>;
  onMoveToRow: (entryId: string, toRowId: string) => void;
}

/**
 * The unassigned photos tray: every candidate and scan no row holds, each
 * with its page, and one move control per photo.
 *
 * The tray is derived, never stored — removing a photo from a row puts it
 * back here and moving it out takes it away, with no copy anywhere. A scan is
 * a whole textless page, named `Page N scan`; it is never auto-assigned and
 * only appears here until the member moves it onto a work. All pages are
 * shown: the tray is short enough to scan, and hiding photos behind a filter
 * made it too easy to leave one behind.
 */
const CandidateTray: React.FC<CandidateTrayProps> = ({
  opened,
  onClose,
  photos,
  rowLabels,
  onMoveToRow,
}) => {
  const rows = [...rowLabels.entries()];

  return (
    <Modal
      opened={opened}
      onClose={onClose}
      title={`Unassigned photos (${photos.length})`}
      size="xl"
    >
      <Stack gap="md">
        {photos.length === 0 ? (
          <Group gap="xs" align="center">
            <IconPhotoOff size={18} aria-hidden />
            <Text size="sm" c="dimmed">
              No unassigned photos. Every extracted photo and scan is on an
              artwork.
            </Text>
          </Group>
        ) : (
          <ScrollArea.Autosize mah={480} type="auto">
            <Stack gap="xs">
              {photos.map((photo, index) => (
                <React.Fragment key={photo.entryId}>
                  {index > 0 ? <Divider /> : null}
                  <Group
                    justify="space-between"
                    wrap="nowrap"
                    align="center"
                    data-testid={`tray-photo-${photo.entryId}`}
                  >
                    <Group gap="sm" wrap="nowrap" align="center">
                      <CandidateThumbnail
                        src={photo.preview}
                        name={photo.name}
                        size={56}
                      />
                      <Stack gap={2}>
                        <Text size="sm">{photo.name}</Text>
                        <Group gap={4}>
                          <Badge size="xs" variant="light" color="gray">
                            Page {photo.page}
                          </Badge>
                          {photo.scan ? (
                            <Badge size="xs" variant="light" color="blue">
                              Scanned page
                            </Badge>
                          ) : null}
                          {photo.fullPage ? (
                            <Badge size="xs" variant="light" color="yellow">
                              Full-page scan
                            </Badge>
                          ) : null}
                          {photo.pages !== undefined &&
                          photo.pages.length >= 3 ? (
                            <Badge size="xs" variant="light" color="gray">
                              Appears on {photo.pages.length} pages
                            </Badge>
                          ) : null}
                        </Group>
                      </Stack>
                    </Group>
                    <Menu position="bottom-end" withinPortal>
                      <Menu.Target>
                        <Button
                          variant="default"
                          size="compact-sm"
                          leftSection={<IconArrowsExchange size={16} />}
                          aria-label={`Move ${photo.name} to an artwork`}
                        >
                          Move
                        </Button>
                      </Menu.Target>
                      <Menu.Dropdown>
                        {rows.length === 0 ? (
                          <Menu.Item disabled>
                            Add a row before assigning photos
                          </Menu.Item>
                        ) : (
                          rows.map(([rowId, label]) => (
                            <Menu.Item
                              key={rowId}
                              leftSection={<IconPhotoPlus size={16} />}
                              onClick={() => onMoveToRow(photo.entryId, rowId)}
                            >
                              Move to {label}
                            </Menu.Item>
                          ))
                        )}
                      </Menu.Dropdown>
                    </Menu>
                  </Group>
                </React.Fragment>
              ))}
            </Stack>
          </ScrollArea.Autosize>
        )}
      </Stack>
    </Modal>
  );
};

export default CandidateTray;
