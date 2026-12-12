import { SegmentedControl, Tooltip } from "@mantine/core";
import type { Icon } from "@tabler/icons-react";

export interface ViewToggleSegment<TValue extends string> {
  value: TValue;
  /** The tooltip text, which is also the segment radio's accessible name. */
  label: string;
  /** The glyph that means this view; the label above names it. */
  icon: Icon;
}

interface ViewToggleProps<TValue extends string> {
  value: TValue;
  onChange: (value: TValue) => void;
  /** The radio group's accessible name: what this toggle controls. */
  name: string;
  /** Exactly two segments, in display order. */
  segments: readonly [ViewToggleSegment<TValue>, ViewToggleSegment<TValue>];
}

/**
 * The two-view switch shared by the manage surfaces: two icons, controlled, and
 * nothing else.
 *
 * Icon-only is a deliberate risk — two bare glyphs say nothing to a screen
 * reader and little to a first-time click — so each segment is a `Tooltip` whose
 * label is also the radio's accessible name (`aria-label`), and the group is
 * named by its caller through `name`. A `SegmentedControl` renders a radio
 * group, so the arrow keys and the checked state come with it.
 *
 * It is generic over its two values rather than tied to one surface's view type,
 * and the labels and icons come from the caller, so a second manage surface can
 * spell and draw its own Table and Grid.
 *
 * It holds no state: the list owns the view and this reports a click, so a
 * toggle can never disagree with what is rendered.
 */
const ViewToggle = <TValue extends string>({
  value,
  onChange,
  name,
  segments,
}: ViewToggleProps<TValue>) => {
  const [first, second] = segments;
  return (
    <SegmentedControl
      size="xs"
      value={value}
      onChange={(next) => {
        // The control's generic is `string`. Mantine only reports the two
        // values it was given, but a report of anything else is ignored rather
        // than coerced to the first segment: coercing would silently change the
        // view for an input this component does not understand.
        if (next === first.value) onChange(first.value);
        else if (next === second.value) onChange(second.value);
      }}
      role="radiogroup"
      aria-label={name}
      data={segments.map(
        ({ value: segmentValue, label, icon: SegmentIcon }) => ({
          value: segmentValue,
          label: (
            <Tooltip label={label} withArrow>
              <span>
                <SegmentIcon
                  size={16}
                  aria-label={label}
                  style={{ display: "block" }}
                />
              </span>
            </Tooltip>
          ),
        }),
      )}
    />
  );
};

export default ViewToggle;
