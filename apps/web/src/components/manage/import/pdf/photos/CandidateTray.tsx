import React, { useMemo, useState } from "react";
import {
  Badge,
  Button,
  Divider,
  Group,
  Menu,
  Modal,
  NumberInput,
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
import type { PdfReviewPhoto } from "../pdfRowModel";
import CandidateThumbnail from "./CandidateThumbnail";

interface CandidateTrayProps {
  opened: boolean;
  onClose: () => void;
  /** Every catalog photo no row holds: candidates, then scans by page. */
  photos: PdfReviewPhoto[];
  pageCount: number;
  /** What each row is called in the move menu. */
  rowLabels: Map<string, string>;
  onMoveToRow: (entryId: string, toRowId: string) => void;
}

type PageFilter = "all" | "unassigned" | "range" | `page:${number}`;

const pageOf = (filter: PageFilter): number | null => {
  if (!filter.startsWith("page:")) return null;
  const page = Number(filter.slice("page:".length));
  return Number.isInteger(page) ? page : null;
};

const asPage = (value: number | string, fallback: number): number => {
  const parsed = typeof value === "number" ? value : Number.parseInt(value, 10);
  return Number.isInteger(parsed) ? parsed : fallback;
};

/**
 * The unassigned photos tray: every candidate and scan no row holds, each
 * with its page, and one move control per photo.
 *
 * The tray is derived, never stored — removing a photo from a row puts it
 * back here and moving it out takes it away, with no copy anywhere. A scan is
 * a whole textless page, named `Page N scan`; it is never auto-assigned and
 * only appears here until the member moves it onto a work. The page filter is
 * the document's page number: a large catalogue's tray is hundreds of
 * thumbnails, and Review's job is to match one page's photos to that page's
 * works. The filter offers all pages, one page, or a from–to range, because a
 * spread or a grid can put one work's photos across neighbouring pages.
 * "Pages with unassigned photos" is the tray itself, so it differs from All
 * pages only in intent; a chosen page or range can be empty, and says so.
 */
const CandidateTray: React.FC<CandidateTrayProps> = ({
  opened,
  onClose,
  photos,
  pageCount,
  rowLabels,
  onMoveToRow,
}) => {
  const [filter, setFilter] = useState<PageFilter>("all");
  const [rangeFrom, setRangeFrom] = useState(1);
  const [rangeTo, setRangeTo] = useState(pageCount);

  const options = useMemo(
    () => [
      { value: "all", label: "All pages" },
      { value: "unassigned", label: "Pages with unassigned photos" },
      { value: "range", label: "Page range" },
      ...Array.from({ length: pageCount }, (_, index) => ({
        value: `page:${index + 1}`,
        label: `Page ${index + 1}`,
      })),
    ],
    [pageCount],
  );

  const page = pageOf(filter);
  const range = useMemo(() => {
    const low = Math.max(1, Math.min(rangeFrom, rangeTo));
    const high = Math.min(pageCount, Math.max(rangeFrom, rangeTo));
    return { low, high };
  }, [rangeFrom, rangeTo, pageCount]);
  const shown =
    filter === "range"
      ? photos.filter(
          (photo) => photo.page >= range.low && photo.page <= range.high,
        )
      : page === null
        ? photos
        : photos.filter((photo) => photo.page === page);

  const rows = [...rowLabels.entries()];

  return (
    <Modal
      opened={opened}
      onClose={onClose}
      title={`Unassigned photos (${photos.length})`}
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

        {filter === "range" ? (
          <Group grow align="flex-end" maw={420}>
            <NumberInput
              label="From page"
              min={1}
              max={pageCount}
              value={rangeFrom}
              onChange={(value) => setRangeFrom(asPage(value, 1))}
            />
            <NumberInput
              label="To page"
              min={1}
              max={pageCount}
              value={rangeTo}
              onChange={(value) => setRangeTo(asPage(value, pageCount))}
            />
          </Group>
        ) : null}

        {shown.length === 0 ? (
          <Group gap="xs" align="center">
            <IconPhotoOff size={18} aria-hidden />
            <Text size="sm" c="dimmed">
              {photos.length === 0
                ? "No unassigned photos. Every extracted photo and scan is on an artwork."
                : filter === "range"
                  ? `No unassigned photos on ${range.low === range.high ? `page ${range.low}` : `pages ${range.low}–${range.high}`}.`
                  : `No unassigned photos on page ${page ?? ""}.`}
            </Text>
          </Group>
        ) : (
          <ScrollArea.Autosize mah={480} type="auto">
            <Stack gap="xs">
              {shown.map((photo, index) => (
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
