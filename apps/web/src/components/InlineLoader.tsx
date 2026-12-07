import React from "react";
import { Group, Loader } from "@mantine/core";

interface InlineLoaderProps {
  /** What is loading, announced by a screen reader. */
  label?: string;
}

/**
 * The one loading state inside a card, modal or list section.
 *
 * A page-level wait uses `PageLoader`; this is the smaller centred spinner for
 * a region whose surrounding content is already on screen.
 */
const InlineLoader: React.FC<InlineLoaderProps> = ({ label = "Loading" }) => (
  <Group justify="center" py="md" role="status" aria-label={label}>
    <Loader size="sm" aria-hidden="true" />
  </Group>
);

export default InlineLoader;
