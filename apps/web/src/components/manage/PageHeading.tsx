import React from "react";
import { Text } from "@mantine/core";
import { MANAGE_TRAIL_BREAKPOINT } from "@/components/layout/manageTrail";

/**
 * The page's own name below the manage trail's breakpoint.
 *
 * On wider screens the breadcrumb trail names the page, so a title in the
 * content would say the same thing twice. Below the breakpoint the trail is
 * hidden — there is no room for it in the 60 px bar — so the page keeps its
 * title as a heading.
 */
const PageHeading: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <Text component="h1" size="h2" hiddenFrom={MANAGE_TRAIL_BREAKPOINT} mb="md">
    {children}
  </Text>
);

export default PageHeading;
