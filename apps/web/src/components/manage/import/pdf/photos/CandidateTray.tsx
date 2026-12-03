import React, { useMemo, useState } from "react";
import {
  Badge,
  Button,
  Divider,
  Group,
  Menu,
  Modal,
  ScrollArea,
  Select,
  Stack,
  Text,
} from "@mantine/core";
import {
  IconArrowsExchange,
  IconPhotoOff,
  IconPhotoPlus,
} from "@tabler/icons-react";
import type { PdfCandidate } from "@arcula/shared";
import CandidateThumbnail from "./CandidateThumbnail";

interface CandidateTrayProps {
  opened: boolean;
  onClose: () => void;
  /** Every candidate no row holds, in the linker's rank order. */
  candidates: PdfCandidate[];
  pageCount: number;
  /** What each row is called in the move menu. */
  rowLabels: Map<string, string>;
  previewFor: (entryId: string) => string | null;
  onMoveToRow: (entryId: string, toRowId: string) => void;
}

type PageFilter = "all" | "unassigned" | `page:${number}`;

const pageOf = (filter: PageFilter): number | null => {
  if (!filter.startsWith("page:")) return null;
  const page = Number(filter.slice("page:".length));
  return Number.isInteger(page) ? page : null;
};

/**
 * The unassigned photos tray: every extracted candidate no row holds, each
 * with its page, and one move control per photo.
 *
 * The tray is derived, never stored — removing a photo from a row puts it
 * back here and moving it out takes it away, with no copy anywhere. The page
 * filter is the document's page number: a large catalogue's tray is hundreds
 * of thumbnails, and Review's job is to match one page's photos to that page's
 * works. "Pages with unassigned photos" is the tray itself, so it differs from
 * All pages only in intent; a specific page can be empty, and says so.
 */
const CandidateTray: React.FC<CandidateTrayProps> = ({
  opened,
  onClose,
  candidates,
  pageCount,
  rowLabels,
  previewFor,
  onMoveToRow,
}) => {
  const [filter, setFilter] = useState<PageFilter>("all");

  const options = useMemo(
    () => [
      { value: "all", label: "All pages" },
      { value: "unassigned", label: "Pages with unassigned photos" },
      ...Array.from({ length: pageCount }, (_, index) => ({
        value: `page:${index + 1}`,
        label: `Page ${index + 1}`,
      })),
    ],
    [pageCount],
  );

  const page = pageOf(filter);
  const shown =
    page === null
      ? candidates
      : candidates.filter((candidate) => candidate.page === page);

  const rows = [...rowLabels.entries()];

  return (
    <Modal
      opened={opened}
      onClose={onClose}
      title={`Unassigned photos (${candidates.length})`}
      size="xl"
    >
      <Stack gap="md">
        <Select
          label="Page"
          data={options}
          value={filter}
          onChange={(value) => setFilter((value ?? "all") as PageFilter)}
          allowDeselect={false}
          w={280}
        />

        {shown.length === 0 ? (
          <Group gap="xs" align="center">
            <IconPhotoOff size={18} aria-hidden />
            <Text size="sm" c="dimmed">
              {candidates.length === 0
                ? "No unassigned photos. Every extracted photo is on an artwork."
                : `No unassigned photos on page ${page ?? ""}.`}
            </Text>
          </Group>
        ) : (
          <ScrollArea.Autosize mah={480} type="auto">
            <Stack gap="xs">
              {shown.map((candidate, index) => (
                <React.Fragment key={candidate.entryId}>
                  {index > 0 ? <Divider /> : null}
                  <Group
                    justify="space-between"
                    wrap="nowrap"
                    align="center"
                    data-testid={`tray-photo-${candidate.entryId}`}
                  >
                    <Group gap="sm" wrap="nowrap" align="center">
                      <CandidateThumbnail
                        src={previewFor(candidate.entryId)}
                        name={candidate.name}
                        size={56}
                      />
                      <Stack gap={2}>
                        <Text size="sm">{candidate.name}</Text>
                        <Group gap={4}>
                          <Badge size="xs" variant="light" color="gray">
                            Page {candidate.page}
                          </Badge>
                          {candidate.fullPage ? (
                            <Badge size="xs" variant="light" color="yellow">
                              Full-page scan
                            </Badge>
                          ) : null}
                          {candidate.pages !== undefined &&
                          candidate.pages.length >= 3 ? (
                            <Badge size="xs" variant="light" color="gray">
                              Appears on {candidate.pages.length} pages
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
                          aria-label={`Move ${candidate.name} to an artwork`}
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
                              onClick={() =>
                                onMoveToRow(candidate.entryId, rowId)
                              }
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
