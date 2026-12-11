/**
 * A Catalogue's Selections: the list a member reaches from the Catalogue's
 * header, and the one place a Selection is created.
 *
 * The page loads the Catalogue (for its name and its canonical address) and the
 * list together, then rewrites the address to `{catalogue-slug}-{id}` once both
 * are known. The empty state is the first visit's explanation of what a
 * Selection is; the modal is the only form in this slice.
 *
 * The list itself — both views, the ticks, the count and the delete dialogs —
 * lives in `SelectionsList`, which this page feeds with the server's rows.
 *
 * Every mutation re-reads the list and only then notifies — the manage area's
 * rule, so the list is always the server's answer rather than a local splice.
 */

import React, { useCallback, useEffect, useState } from "react";
import {
  Alert,
  Button,
  Group,
  Modal,
  Stack,
  Text,
  Textarea,
  TextInput,
} from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { IconArrowBackUp, IconLibraryPlus } from "@tabler/icons-react";
import { Link, useNavigate, useParams } from "react-router-dom";
import {
  catalogueSlug,
  parseId,
  type Catalogue,
  type SelectionPageRow,
} from "@arcula/shared";
import EmptyListPanel from "@/components/manage/catalogue/EmptyListPanel";
import SelectionsList from "@/components/manage/catalogue/SelectionsList";
import PageHead from "@/metadata/PageHead";
import PageLoader from "@/components/PageLoader";
import { pageTitle } from "@/metadata/pageTitle";
import { catalogueService } from "@/services/catalogueService";
import { selectionService } from "@/services/selectionService";
import { ApiRequestError } from "@/services/api";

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

  // The list's deletes refetch through here. A failed refresh is not a failed
  // delete: the page reports it above the list without pretending the write
  // did not land.
  const reloadAfterDelete = useCallback(async () => {
    try {
      await loadList();
    } catch (err) {
      console.error("Error reloading the selections:", err);
      setListError("Could not load the selections. Try again.");
    }
  }, [loadList]);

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

  const head = <PageHead title={pageTitle("Selections", catalogue?.name)} />;

  if (!catalogueId) {
    return (
      <>
        {head}
        <Alert color="red">Catalogue not found</Alert>
      </>
    );
  }

  if (loading) {
    return (
      <>
        {head}
        <PageLoader label="Loading selections" />
      </>
    );
  }

  if (pageError) {
    return (
      <>
        {head}
        <Alert color="red">{pageError}</Alert>
      </>
    );
  }

  return (
    <>
      {head}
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

      {selections.length === 0 ? (
        <EmptyListPanel>
          <Stack align="center" gap="sm">
            <Text size="h3">No selections yet</Text>
            <Text c="dimmed" maw={520} ta="center">
              A selection is a curated subset of this catalogue&rsquo;s artworks
              with its own address. Start one, then add artworks in the order
              you want them shown.
            </Text>
            <Button
              onClick={openCreate}
              mt="sm"
              leftSection={<IconLibraryPlus size={16} />}
            >
              Create your first selection
            </Button>
          </Stack>
        </EmptyListPanel>
      ) : catalogue ? (
        <SelectionsList
          catalogue={catalogue}
          catalogueParam={param ?? ""}
          selections={selections}
          onReload={reloadAfterDelete}
        />
      ) : null}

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
