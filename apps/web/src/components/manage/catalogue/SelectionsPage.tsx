/**
 * A Catalogue's Selections: the list a member reaches from the Catalogue's
 * header, and the one place a Selection is created.
 *
 * The page loads the Catalogue (for its name and its canonical address) and the
 * list together, then rewrites the address to `{catalogue-slug}-{id}` once both
 * are known. The empty state is the first visit's explanation of what a
 * Selection is; the modal is the only form in this slice.
 *
 * The search is the address's, not local state: `?q=` is read on every render,
 * so reload, Back/Forward and a hand-edited query all produce the same list.
 * Typing commits after a pause with a history replace — one entry per pause
 * would flood the Back stack — and a query whose caps it breaks is explained
 * inline instead of being sent.
 *
 * The list itself — both views, the ticks, the count and the delete dialogs —
 * lives in `SelectionsList`, which this page feeds with the server's rows and
 * the read's lifecycle (fetching, settled, failed). The page owns the read
 * because every list load goes through it, including the refetches after a
 * create or a delete.
 *
 * Every mutation re-reads the list and only then notifies — the manage area's
 * rule, so the list is always the server's answer rather than a local splice.
 */

import React, { useCallback, useEffect, useRef, useState } from "react";
import debounce from "lodash/debounce";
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
import {
  Link,
  useLocation,
  useNavigate,
  useParams,
  useSearchParams,
} from "react-router-dom";
import {
  catalogueSlug,
  MAX_SEARCH_QUERY_LENGTH,
  parseId,
  searchQueryOverflow,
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

// Long enough to collect a word, short enough that the list feels live. The
// debounce is the only reason typing does not issue a read per keystroke; it
// matches the Catalogue artwork search, which this page mirrors.
const SEARCH_DEBOUNCE_MS = 300;

const SelectionsPage: React.FC = () => {
  const { catalogueId: param } = useParams<{ catalogueId: string }>();
  // Routes carry "{slug}-{id}" but the API needs the id alone; parsing down to
  // the id is what lets the canonical rewrite change the address without
  // re-triggering the fetch.
  const catalogueId = parseId(param ?? "");
  const navigate = useNavigate();
  const location = useLocation();
  // The committed query belongs to the address, so a search is reloadable,
  // bookmarkable and shared, and Back/Forward moves between results.
  const [searchParams, setSearchParams] = useSearchParams();
  const query = (searchParams.get("q") ?? "").trim();
  const searchActive = query !== "";

  const [catalogue, setCatalogue] = useState<Catalogue | null>(null);
  const [selections, setSelections] = useState<SelectionPageRow[]>([]);
  // The Catalogue itself is the first load; a list read is separate, because
  // searching replaces the rows without unmounting the page.
  const [loading, setLoading] = useState(true);
  const [pageError, setPageError] = useState<string | null>(null);
  // A list read in flight, distinct from the first catalogue load: the
  // previous rows stay on screen under it.
  const [fetching, setFetching] = useState(false);
  // Whether the list has answered at all. Before its first answer "no
  // selections" is not known, so neither empty panel may claim anything.
  const [listSettled, setListSettled] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [inlineError, setInlineError] = useState<string | null>(null);
  // The typed value belongs to the query it was typed under. While they agree
  // the draft wins; when the address gains a query the collector did not type
  // (load, Back/Forward), the key no longer matches and the committed query is
  // shown instead. This keeps a draft intact through a re-render without a
  // setState-in-effect.
  const [draft, setDraft] = useState({ forQuery: query, text: query });
  const inputValue = draft.forQuery === query ? draft.text : query;

  // Every list read gets an id; an answer whose id is no longer current is an
  // older query's result and is discarded, however the network ordered them.
  const requestId = useRef(0);

  const [createOpen, setCreateOpen] = useState(false);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [creating, setCreating] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  // One read, one request id. It reports its own failure and keeps the rows it
  // already had: a failed search is an inline answer, not an empty page. The
  // wording follows the read that failed — only a query is a search.
  const loadList = useCallback(
    async (search: string) => {
      if (!catalogueId) return;
      const id = ++requestId.current;
      setFetching(true);
      setSearchError(null);
      try {
        const rows = await selectionService.list(catalogueId, search);
        if (id !== requestId.current) return;
        setSelections(rows);
      } catch (err) {
        if (id !== requestId.current) return;
        console.error("Error loading the selections:", err);
        setSearchError(
          search.trim() === ""
            ? "Could not load the selections. Try again."
            : "Could not search the selections. Try again.",
        );
      } finally {
        if (id === requestId.current) {
          setFetching(false);
          setListSettled(true);
        }
      }
    },
    [catalogueId],
  );

  useEffect(() => {
    if (!catalogueId) return;
    let cancelled = false;
    const load = async () => {
      try {
        const loadedCatalogue =
          await catalogueService.getCatalogue(catalogueId);
        if (cancelled) return;
        if (!loadedCatalogue) {
          setPageError("Catalogue not found");
          return;
        }
        setCatalogue(loadedCatalogue);
        setPageError(null);
      } catch (err) {
        if (cancelled) return;
        console.error("Error loading the selections:", err);
        setPageError("Could not load the catalogue");
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [catalogueId]);

  // The list follows the committed query once the Catalogue is known. The
  // query is a string rather than the searchParams object, so a navigation
  // that does not change `q` cannot loop the fetch. The async wrapper keeps
  // the effect's body free of synchronous setState.
  useEffect(() => {
    if (!catalogue) return;
    void (async () => {
      await loadList(query);
    })();
  }, [catalogue, loadList, query]);

  // Once the name is known, put the canonical "{slug}-{id}" in the address bar.
  // `replace` swaps the current history entry so Back returns to wherever the
  // member came from; the search is carried over, or a shared `?q=…` would be
  // dropped a moment after load. A Catalogue that failed to load never reaches
  // here, so a private name is never written into history.
  useEffect(() => {
    if (!param || !catalogue) return;
    const canonical = catalogueSlug(catalogue.name, catalogue.id);
    if (canonical === param) return;
    void navigate(
      {
        pathname: `/manage/catalogue/${canonical}/selections`,
        search: location.search,
      },
      { replace: true },
    );
  }, [param, catalogue, navigate, location.search]);

  /**
   * Write a query to the address and let the list follow it. Live search
   * replaces the current history entry, so a pause is not a Back step, while
   * the address still carries `q`, so reload, bookmark and share keep working.
   * Clearing removes `q`. A query that breaks a cap is explained inline and
   * never sent.
   */
  const commit = (raw: string) => {
    const next = raw.trim();
    const overflow = searchQueryOverflow(next);
    if (overflow !== null) {
      setInlineError(
        overflow === "too-many-terms"
          ? "Use 10 words or fewer."
          : `Use ${MAX_SEARCH_QUERY_LENGTH} characters or fewer.`,
      );
      setDraft({ forQuery: query, text: next });
      return;
    }
    setInlineError(null);
    setDraft({ forQuery: next, text: next });

    const params = new URLSearchParams(searchParams);
    if (next) params.set("q", next);
    else params.delete("q");
    // An unchanged address needs no refetch (clearing uncommitted draft text is
    // the common case).
    if (params.toString() === searchParams.toString()) return;
    setSearchParams(params, { replace: true });
  };

  // Typing commits after a pause instead of on Enter. The timer is created once
  // and reads the latest `commit` through a ref, so a render caused by the
  // catalogue or the list does not reset the debounce clock; the cleanup
  // cancels it on unmount.
  const commitRef = useRef(commit);
  useEffect(() => {
    commitRef.current = commit;
  });
  const debouncedCommitRef = useRef<ReturnType<typeof debounce> | null>(null);
  useEffect(() => {
    const debounced = debounce((value: string) => {
      commitRef.current(value);
    }, SEARCH_DEBOUNCE_MS);
    debouncedCommitRef.current = debounced;
    return () => debounced.cancel();
  }, []);

  // The X clears the input, the address and any search still waiting on the
  // debounce: cancelling first is what stops a pending commit from putting the
  // query back a moment after the collector dropped it.
  const clearSearch = () => {
    debouncedCommitRef.current?.cancel();
    commit("");
  };

  const changeSearch = (text: string) => {
    setInlineError(null);
    setDraft({ forQuery: query, text });
    debouncedCommitRef.current?.(text);
  };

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
      await loadList(query);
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

  // An empty Catalogue is the one state the page owns: its explanation and its
  // differently-worded way in sit outside the list. A query that matched
  // nothing is the list's own state, so a failed or unfinished read never
  // claims the Catalogue is empty.
  const emptyCatalogue =
    listSettled &&
    !searchActive &&
    searchError === null &&
    selections.length === 0;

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

      {emptyCatalogue ? (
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
          searchQuery={query}
          searchValue={inputValue}
          searchInputError={inlineError}
          onSearchChange={changeSearch}
          onClearSearch={clearSearch}
          fetching={fetching}
          listSettled={listSettled}
          searchError={searchError}
          onRetry={() => void loadList(query)}
          onReload={() => loadList(query)}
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
