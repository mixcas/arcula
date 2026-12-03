import React from "react";
import { Paper } from "@mantine/core";

/**
 * The frame a manage list wears when it has nothing to show.
 *
 * Not the datatable's `emptyState`: `mantine-datatable` draws that in an
 * absolutely positioned overlay with `pointer-events: none`, and the table's
 * root hides overflow, so a control inside it is unreachable and the panel
 * cannot give the table height. See apps/web/AGENTS.md.
 */
const EmptyListPanel: React.FC<{ children: React.ReactNode }> = ({
  children,
}) => (
  <Paper withBorder p="xl" ta="center">
    {children}
  </Paper>
);

export default EmptyListPanel;
