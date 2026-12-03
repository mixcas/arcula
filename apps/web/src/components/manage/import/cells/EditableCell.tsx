import React, { useRef, useState } from "react";
import { Box, Text, Textarea, TextInput } from "@mantine/core";

interface EditableCellProps {
  /** The committed value for this cell. */
  value: string;
  /** Multi-line fields (notes) get a textarea. */
  multiline?: boolean;
  /**
   * Render the input immediately instead of swapping it in on click. The PDF
   * review uses this: a table of plain text hides that every cell is editable.
   */
  alwaysEditing?: boolean;
  /** The field's label, used as the input's accessible name. */
  label?: string;
  /**
   * The live validation message for this cell, e.g. "Artist name is required".
   * `undefined` means the cell is fine. When set, the cell is framed in red
   * and the message is shown beneath the value.
   */
  errorMessage?: string;
  /** Extra line under the value, e.g. "converted from 03/04/2024". */
  hint?: string;
  /** Called with the new value when the inline edit is committed. */
  onCommit: (value: string) => void;
}

/**
 * Editable table cell for the review step.
 *
 * By default it renders a plain, clickable text node so the datatable stays
 * light; clicking swaps in a text input (or textarea for multiline fields)
 * that commits on Enter/blur and cancels on Escape. `alwaysEditing` renders
 * the input straight away, which is the PDF review's affordance: the member
 * should not have to discover that a value is editable.
 *
 * A null draft means "not editing", so the input always shows the committed
 * value; while focused, the draft wins. That keeps typing from re-rendering
 * the parent, lets an external value (a retry, a restored draft) appear when
 * the field is not focused, and needs no effect to synchronise the two.
 *
 * Cells with an `errorMessage` get a red input and the message beneath it, so
 * a failing required field like an empty `artistName` announces itself
 * instead of hiding behind a lone dash.
 */
const EditableCell: React.FC<EditableCellProps> = ({
  value,
  multiline = false,
  alwaysEditing = false,
  label,
  errorMessage,
  hint,
  onCommit,
}) => {
  // null = not editing; the input then shows the committed `value`.
  const [draft, setDraft] = useState<string | null>(null);
  const skipCommit = useRef(false);

  if (alwaysEditing) {
    const commit = (): void => {
      const next = draft;
      setDraft(null);
      if (skipCommit.current) {
        skipCommit.current = false;
        return;
      }
      if (next !== null && next !== value) onCommit(next);
    };
    const onKeyDown = (
      event: React.KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>,
    ): void => {
      if (multiline) {
        // Cmd/Ctrl+Enter commits a textarea; Enter alone inserts a newline.
        if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
          event.currentTarget.blur();
        }
      } else if (event.key === "Enter") {
        event.currentTarget.blur();
      }
      if (event.key === "Escape") {
        skipCommit.current = true;
        setDraft(null);
        event.currentTarget.blur();
      }
    };

    const sharedProps = {
      value: draft ?? value,
      onChange: (
        event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>,
      ) => setDraft(event.currentTarget.value),
      onFocus: () => setDraft((current) => current ?? value),
      onBlur: commit,
      onKeyDown,
      error: errorMessage || undefined,
      placeholder: "—",
      "aria-label": label ?? "Edit value",
      size: "xs" as const,
      // Fill the cell: the review table's padding is deliberately tight, and
      // the reclaimed width belongs to the input rather than the gap.
      styles: { root: { minWidth: 120, flex: 1 } },
    };

    return multiline ? (
      <Textarea {...sharedProps} autosize minRows={2} maxRows={5} />
    ) : (
      <TextInput {...sharedProps} />
    );
  }

  if (draft !== null) {
    const commit = () => {
      const next = draft;
      setDraft(null);
      onCommit(next);
    };
    const cancel = () => setDraft(null);

    const sharedProps = {
      value: draft,
      onChange: (
        e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>,
      ) => setDraft(e.currentTarget.value),
      onBlur: commit,
      // Mantine draws its own red ring + inline message while editing, so the
      // fix target stays just as obvious in the input as it was in the cell.
      error: errorMessage || undefined,
      autoFocus: true,
      onFocus: (e: React.FocusEvent<HTMLInputElement | HTMLTextAreaElement>) =>
        e.currentTarget.select(),
      styles: { root: { minWidth: 140 } },
    };

    if (multiline) {
      return (
        <Textarea
          {...sharedProps}
          minRows={2}
          onKeyDown={(e) => {
            // Cmd/Ctrl+Enter commits a textarea; Enter alone inserts a newline.
            if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
              e.currentTarget.blur();
            }
            if (e.key === "Escape") {
              cancel();
            }
          }}
        />
      );
    }

    return (
      <TextInput
        {...sharedProps}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.currentTarget.blur();
          }
          if (e.key === "Escape") {
            cancel();
          }
        }}
      />
    );
  }

  return (
    <Box
      onClick={() => setDraft(value)}
      style={{
        cursor: "text",
        minWidth: 60,
        // An errored cell becomes its own red region (frame + wash + bold red
        // text) so it is visible even when—especially when—the value is empty
        // and all that's left to display is the "—" dash.
        ...(errorMessage
          ? {
              background: "var(--mantine-color-red-0)",
              border: "1px dashed var(--mantine-color-red-6)",
              borderRadius: 4,
              padding: "2px 6px",
            }
          : undefined),
      }}
      aria-label={value || "empty value, click to edit"}
    >
      <Text
        size="sm"
        c={errorMessage ? "red" : value ? undefined : "dimmed"}
        fw={errorMessage ? 600 : undefined}
      >
        {value || "—"}
      </Text>
      {errorMessage ? (
        <Text size="xs" c="red" fw={500}>
          {errorMessage}
        </Text>
      ) : null}
      {hint ? (
        <Text size="xs" c="dimmed">
          {hint}
        </Text>
      ) : null}
    </Box>
  );
};

export default EditableCell;
