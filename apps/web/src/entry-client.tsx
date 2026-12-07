import "@mantine/core/styles.css";
import "@mantine/dates/styles.css";
import "@mantine/dropzone/styles.css";
import "@mantine/carousel/styles.css";
// No @mantine/modals/styles.css: the package ships none — Modal/Overlay styles
// come from @mantine/core above.
import "@mantine/notifications/styles.css";
import "mantine-datatable/styles.css";

import { hydrateApp } from "./hydrateApp";

/**
 * The browser entry.
 *
 * The stylesheet imports stay here, next to the hydration they style. The
 * document is the hydration root: the server rendered `<html>` and this module
 * attaches to it, so there is no `#root` element and no second head owner.
 */
hydrateApp();
