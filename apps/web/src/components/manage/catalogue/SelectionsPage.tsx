/**
 * A Catalogue's Selections: the list a member reaches from the Catalogue's
 * header, and the one place a Selection is created.
 *
 * The page loads the Catalogue (for its name and its canonical address) and the
 * list together, then rewrites the address to `{catalogue-slug}-{id}` once both
 * are known. The empty state is the first visit's explanation of what a
 * Selection is; the modal is the only form in this slice.
 *
 * Every mutation re-reads the list and only then notifies — the manage area's
 * rule, so the list is always the server's answer rather than a local splice.
 */

import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  Alert,
  Badge,
  Box,
  Button,
  Group,
  Loader,
  Modal,
  Stack,
  Text,
  Textarea,
  TextInput,
} from "@mantine/core";
import { modals } from "@mantine/modals";
import { notifications } from "@mantine/notifications";
import { DataTable, type DataTableColumn } from "mantine-datatable";
import { IconArrowBackUp, IconLibraryPlus } from "@tabler/icons-react";
import { Link, useNavigate, useParams } from "react-router-dom";
import {
  catalogueSlug,
  parseId,
  selectionSlug,
  type Catalogue,
  type SelectionPageRow,
} from "@arcula/shared";
import { catalogueService } from "@/services/catalogueService";
import { selectionService } from "@/services/selectionService";
import { ApiRequestError } from "@/services/api";
import { relativeTime } from "@/utils/relativeTime";

/** What a member calls a Selection's audience, as the badge shows it. */
const visibilityWord = (row: SelectionPageRow): string => {
  if (!row.isPublic) return "Private";
  return row.isPasswordProtected === true ? "Protected" : "Public";
};

const artworksWord = (count: number): string =>
  count === 1 ? "1 artwork" : `${count} artworks`;

const DELETE_MODAL_ID = "delete-selection-row";

const SelectionsPage: React.FC = () => {
  const { catalogueId: param } = useParams<{ catalogueId: string }>();
  // Routes carry "{slug}-{id}" but the API needs the id alone; parsing down to
  // the id is what lets the canonical rewrite change the address without
  // re-triggering the fetch.
  const catalogueId = parseId(param ?? "");
  const navigate = useNavigate();

  const [catalogue, setCatalogue] = useState<Catalogue | null>(null);
  const [selections, setSelections] = useState<SelectionPageRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [pageError, setPageError] = useState<string | null>(null);
  const [listError, setListError] = useState<string | null>(null);

  const [createOpen, setCreateOpen] = useState(false);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [creating, setCreating] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const loadList = useCallback(async () => {
    if (!catalogueId) return;
    const rows = await selectionService.list(catalogueId);
    setSelections(rows);
    setListError(null);
  }, [catalogueId]);

  useEffect(() => {
    if (!catalogueId) return;
    let cancelled = false;
    const load = async () => {
      try {
        const [loadedCatalogue, rows] = await Promise.all([
          catalogueService.getCatalogue(catalogueId),
          selectionService.list(catalogueId),
        ]);
        if (cancelled) return;
        if (!loadedCatalogue) {
          setPageError("Catalogue not found");
          return;
        }
        setCatalogue(loadedCatalogue);
        setSelections(rows);
        setPageError(null);
        setListError(null);
      } catch (err) {
        if (cancelled) return;
        console.error("Error loading the selections:", err);
        setListError("Could not load the selections. Try again.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [catalogueId]);

  // Once the name is known, put the canonical "{slug}-{id}" in the address bar.
  // `replace` swaps the current history entry so Back returns to wherever the
  // member came from. A Catalogue that failed to load never reaches here, so a
  // private name is never written into history.
  useEffect(() => {
    if (!param || !catalogue) return;
    const canonical = catalogueSlug(catalogue.name, catalogue.id);
    if (canonical === param) return;
    void navigate(`/manage/catalogue/${canonical}/selections`, {
      replace: true,
    });
  }, [param, catalogue, navigate]);

  const openCreate = () => {
    setName("");
    setDescription("");
    setFormError(null);
    setCreateOpen(true);
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    const trimmedName = name.trim();
    if (trimmedName === "") {
      setFormError("Selection name is required");
      return;
    }
    if (creating) return;
    setCreating(true);
    setFormError(null);
    try {
      await selectionService.create(catalogueId, {
        name: trimmedName,
        description: description.trim() === "" ? undefined : description.trim(),
      });
      await loadList();
      setCreateOpen(false);
      notifications.show({
        color: "green",
        title: "Selection created",
        message: "Add artworks from the catalogue when you are ready.",
      });
    } catch (err) {
      console.error("Error creating the selection:", err);
      setFormError(
        err instanceof ApiRequestError
          ? err.message
          : "Could not create the selection. Nothing was created — try again.",
      );
    } finally {
      setCreating(false);
    }
  };

  // As on the artworks table, the dialog stays up while the write is in flight
  // and says why if it fails: a row that silently closes and then fails leaves
  // the member unsure whether the Selection is gone. No onCancel — cancelling
  // must not change the list or the page.
  const confirmDelete = (selection: SelectionPageRow) => {
    modals.openConfirmModal({
      modalId: DELETE_MODAL_ID,
      title: `Delete “${selection.name}”?`,
      centered: true,
      closeOnConfirm: false,
      children: (
        <Text size="sm">
          The selection will be removed and its address will stop working. Its
          artworks, their photos and the catalogue are untouched.
        </Text>
      ),
      labels: { confirm: "Delete", cancel: "Cancel" },
      confirmProps: { color: "red" },
      onConfirm: () => {
        modals.updateModal({
          modalId: DELETE_MODAL_ID,
          children: <Text size="sm">Deleting…</Text>,
          cancelProps: { disabled: true },
          confirmProps: { color: "red", loading: true },
          closeOnClickOutside: false,
          closeOnEscape: false,
        });
        void (async () => {
          try {
            await selectionService.remove(catalogueId, selection.id);
            await loadList();
            modals.close(DELETE_MODAL_ID);
            notifications.show({
              color: "green",
              title: "Selection deleted",
              message: `“${selection.name}” was removed. Its artworks and photos are untouched.`,
            });
          } catch (err) {
            console.error("Error deleting the selection:", err);
            modals.updateModal({
              modalId: DELETE_MODAL_ID,
              children: (
                <Alert color="red" title="Could not delete">
                  {err instanceof ApiRequestError
                    ? err.message
                    : "Nothing was deleted. Check your connection and try again."}
                </Alert>
              ),
              cancelProps: {},
              confirmProps: { color: "red" },
              closeOnClickOutside: true,
              closeOnEscape: true,
            });
          }
        })();
      },
    });
  };

  // The row action, not the name, is the link: this is the same grammar as
  // the artworks table (data columns, one pinned action), and it keeps the
  // Selection's name plain text a reader can select.
  const columns = useMemo<DataTableColumn<SelectionPageRow>[]>(
    () => [
      {
        accessor: "name",
        title: "Name",
        render: (selection) => <Text>{selection.name}</Text>,
      },
      {
        accessor: "visibility",
        title: "Visibility",
        render: (selection) => (
          <Badge variant="light" color={selection.isPublic ? "green" : "gray"}>
            {visibilityWord(selection)}
          </Badge>
        ),
      },
      {
        accessor: "workCount",
        title: "Artworks",
        render: (selection) => <Text>{artworksWord(selection.workCount)}</Text>,
      },
      {
        accessor: "updatedAt",
        title: "Last change",
        render: (selection) => <Text>{relativeTime(selection.updatedAt)}</Text>,
      },
      {
        accessor: "actions",
        title: "",
        width: 200,
        pinned: "right",
        sortable: false,
        render: (selection) => (
          <Group gap="xs" wrap="nowrap" justify="flex-end">
            <Button
              size="compact-xs"
              variant="default"
              component={Link}
              to={`/manage/catalogue/${param ?? ""}/selection/${selectionSlug(
                selection.name,
                selection.id,
              )}`}
              aria-label={`Open ${selection.name}`}
            >
              Open
            </Button>
            <Button
              size="compact-xs"
              color="red"
              variant="light"
              onClick={() => confirmDelete(selection)}
              aria-label={`Delete ${selection.name}`}
            >
              Delete
            </Button>
          </Group>
        ),
      },
    ],
    [param, confirmDelete],
  );

  if (!catalogueId) {
    return <Alert color="red">Catalogue not found</Alert>;
  }

  if (loading) {
    return (
      <Group justify="center" py="xl">
        <Loader />
      </Group>
    );
  }

  if (pageError) {
    return <Alert color="red">{pageError}</Alert>;
  }

  return (
    <>
      <Group justify="space-between" align="center" mb="xl" gap="xl">
        <Group>
          <Text size="h2">Selections</Text>
          {catalogue ? (
            <Text c="dimmed" size="sm">
              from {catalogue.name}
            </Text>
          ) : null}
        </Group>
        <Group>
          <Button
            component={Link}
            to={`/manage/catalogue/${param ?? ""}`}
            variant="outline"
            leftSection={<IconArrowBackUp size={16} />}
          >
            Back to catalogue
          </Button>
          {/* Always present, as the artworks page keeps Add artwork: the empty
              state offers its own differently-worded way in, so the two never
              read as the same control to a screen reader. */}
          <Button
            onClick={openCreate}
            leftSection={<IconLibraryPlus size={16} />}
          >
            Create selection
          </Button>
        </Group>
      </Group>

      {listError ? (
        <Alert color="red" mb="xl">
          {listError}
        </Alert>
      ) : null}

      <Stack gap="md">
        {selections.length > 0 ? (
          <Text size="sm" c="dimmed">
            {selections.length === 1
              ? "1 selection"
              : `${selections.length} selections`}
          </Text>
        ) : null}

        <DataTable<SelectionPageRow>
          idAccessor="id"
          records={selections}
          columns={columns}
          withTableBorder
          highlightOnHover
          striped={false}
          minHeight={200}
          emptyState={
            // A Box, not a Text: the empty state is a Stack of copy and a
            // control, and a <div> inside a <p> is not markup.
            <Box p="xl" ta="center">
              <Stack align="center" gap="sm">
                <Text size="h3">No selections yet</Text>
                <Text c="dimmed" maw={520} ta="center">
                  A selection is a curated subset of this catalogue&rsquo;s
                  artworks with its own address. Start one, then add artworks in
                  the order you want them shown.
                </Text>
                <Button
                  onClick={openCreate}
                  mt="sm"
                  leftSection={<IconLibraryPlus size={16} />}
                >
                  Create your first selection
                </Button>
              </Stack>
            </Box>
          }
        />
      </Stack>

      <Modal
        opened={createOpen}
        onClose={() => {
          if (!creating) setCreateOpen(false);
        }}
        title="New selection"
        centered
      >
        <form
          onSubmit={(event) => {
            void submit(event);
          }}
        >
          <Stack>
            <TextInput
              label="Name"
              value={name}
              onChange={(event) => {
                setName(event.currentTarget.value);
                setFormError(null);
              }}
              required
              data-autofocus
              error={formError}
            />
            <Textarea
              label="Description"
              value={description}
              onChange={(event) => setDescription(event.currentTarget.value)}
              autosize
              minRows={2}
            />
            <Group justify="flex-end">
              <Button
                type="button"
                variant="default"
                onClick={() => setCreateOpen(false)}
                disabled={creating}
              >
                Cancel
              </Button>
              <Button type="submit" loading={creating}>
                Create selection
              </Button>
            </Group>
          </Stack>
        </form>
      </Modal>
    </>
  );
};

export default SelectionsPage;
