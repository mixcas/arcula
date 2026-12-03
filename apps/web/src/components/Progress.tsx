/**
 * The app's progress bar: Mantine's `Progress` with the drawn width held inside
 * a usable range.
 *
 * Ten is a floor because a bar is the interface's only answer to "is this
 * working, or has it stopped?". At the moment work starts the fraction is 0, so
 * a raw bar draws nothing and reads exactly like one that has stalled; any
 * sliver of fill says the work began. It is not a preference for a chunkier
 * bar: it is the smallest honest drawing of "started", and every call site gets
 * it so none can silently draw 0 again. The cap keeps rounding from painting
 * past the track, and a non-finite fraction — a 0/0 ratio while a count is
 * unknown — falls back to the floor rather than an invalid width.
 *
 * Props are Mantine's unchanged, `value` required, everything else forwarded.
 * `aria-valuenow` reports the drawn value, so assistive tech hears the same
 * 10% a freshly started bar shows. `Progress.Root` / `Progress.Section`
 * composition is deliberately not passed through: no call site composes a bar,
 * and a composite bar should be a considered addition rather than an accident.
 */

import { Progress as MantineProgress } from "@mantine/core";
import type { ProgressProps } from "@mantine/core";
import React from "react";

const FLOOR = 10;
const CAP = 100;

/** The width actually drawn, never below the floor or past the track. */
const drawnValue = (value: number) =>
  Number.isFinite(value) ? Math.min(CAP, Math.max(FLOOR, value)) : FLOOR;

const Progress: React.FC<ProgressProps> = ({ value, ...rest }) => (
  <MantineProgress {...rest} value={drawnValue(value)} />
);

export default Progress;
