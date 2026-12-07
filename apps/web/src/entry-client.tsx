import "./app.css";

import { hydrateApp } from "./hydrateApp";

/**
 * The browser entry.
 *
 * The stylesheet imports stay here, next to the hydration they style. The
 * document is the hydration root: the server rendered `<html>` and this module
 * attaches to it, so there is no `#root` element and no second head owner.
 */
hydrateApp();
