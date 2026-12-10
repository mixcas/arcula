import React from "react";
import { Button, Group } from "@mantine/core";
import { Link } from "react-router-dom";
import AppTitle from "@/components/AppTitle";
import ManageBreadcrumbs from "./ManageBreadcrumbs";

/**
 * The app header's height, in pixels.
 *
 * Exported because it is not the bar's private business: whatever renders in
 * the bar sits in it, and a body that fills the window under it — the Catalogue
 * PDF viewer's preview — sizes against the same number rather than writing 60 a
 * second time.
 */
export const APP_HEADER_HEIGHT = 60;

interface HeaderBarProps {
  /**
   * Where the wordmark leads. The public chrome sends a visitor home; the
   * authenticated chrome sends an account holder to the dashboard.
   */
  homePath: string;
  /** What sits at the far end of the bar: the account control, or its signed-out counterpart. */
  right?: React.ReactNode;
}

/**
 * The app's one header bar.
 *
 * It owns the shape both shells render — a row that fills the shell's header
 * slot, the wordmark and the manage breadcrumb trail on the left, a right-hand
 * slot — so the public header and the manage header cannot drift apart. What
 * fills the slot is the caller's: a shell passes its account control, and a
 * page keeps its own branded bar. The bar draws no surface of its own; the
 * shell's header slot supplies it (`AppShellLayout`).
 */
const HeaderBar: React.FC<HeaderBarProps> = ({ homePath, right }) => (
  <Group h="100%" px="md" justify="space-between" wrap="nowrap">
    <Group gap="md" wrap="nowrap" style={{ minWidth: 0 }}>
      <Button
        variant="subtle"
        component={Link}
        to={homePath}
        style={{ flexShrink: 0 }}
      >
        <AppTitle />
      </Button>
      <ManageBreadcrumbs />
    </Group>
    {right}
  </Group>
);

export default HeaderBar;
