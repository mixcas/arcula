import React from "react";
import { Text } from "@mantine/core";
import { PRODUCT_NAME } from "@arcula/shared";

/**
 * The product wordmark, and the only place in the app the name is written down.
 *
 * The word comes from `PRODUCT_NAME`, so the accent lives in one place; the
 * transform is presentation. Caps because the display face had only capital
 * glyphs before the family changed; Syne ships lowercase, so the transform
 * keeps the wordmark looking the way it did — and Spanish keeps the accent in
 * capitals, so `ÁRCULA` is the name, not a different mark.
 *
 * Rendered as a span, not a paragraph or a heading: each header puts it inside
 * a link, where it is incidental text in that control, and wraps it in its own
 * link to that header's home.
 */
const AppTitle: React.FC = () => (
  <Text size="lg" ff="heading" fw={800} tt="uppercase" component="span">
    {PRODUCT_NAME}
  </Text>
);

export default AppTitle;
