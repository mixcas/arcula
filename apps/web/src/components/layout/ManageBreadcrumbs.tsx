import React from "react";
import { Anchor, Box, Breadcrumbs, Text } from "@mantine/core";
import { Link, useLocation } from "react-router-dom";
import { buildManageTrail, MANAGE_TRAIL_BREAKPOINT } from "./manageTrail";

/**
 * The manage-only trail beside the wordmark.
 *
 * It is kept out of the bar's right-hand slot because it belongs with the
 * wordmark: both answer "where am I?" and both lead back through the manage
 * area. Below its breakpoint the trail is hidden rather than allowed to wrap
 * inside a 60 px bar; the page heading remains the location cue there.
 *
 * The route is read here, not passed in, so the shared bar stays a pure layout
 * component and the breadcrumb module owns its own router concern.
 */
const ManageBreadcrumbs: React.FC = () => {
  const { pathname } = useLocation();
  const items = buildManageTrail(pathname);

  if (items.length === 0) {
    return null;
  }

  return (
    <Box
      component="nav"
      aria-label="Breadcrumb"
      visibleFrom={MANAGE_TRAIL_BREAKPOINT}
      style={{ minWidth: 0, overflow: "hidden" }}
    >
      <Breadcrumbs
        separatorMargin="xs"
        style={{ flexWrap: "nowrap" }}
        // Breadcrumbs' own item style sets line-height: 1, which the header's
        // overflow clipping then cuts descenders from. Give the glyphs room.
        styles={{ breadcrumb: { lineHeight: 1.4 } }}
      >
        {items.map((item, index) => {
          const current = index === items.length - 1;
          const key = `${item.label}-${index}`;

          return current ? (
            <Text
              key={key}
              size="sm"
              fw={500}
              truncate
              maw={240}
              title={item.label}
              aria-current="page"
            >
              {item.label}
            </Text>
          ) : (
            <Anchor
              key={key}
              component={Link}
              to={item.to ?? "/manage"}
              size="sm"
              c="dimmed"
              underline="never"
              truncate
              maw={200}
              title={item.label}
            >
              {item.label}
            </Anchor>
          );
        })}
      </Breadcrumbs>
    </Box>
  );
};

export default ManageBreadcrumbs;
