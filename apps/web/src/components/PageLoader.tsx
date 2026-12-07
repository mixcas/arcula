import React from "react";
import { Center, Loader } from "@mantine/core";

interface PageLoaderProps {
  /** What is loading, announced by a screen reader. */
  label?: string;
}

/**
 * The one full-page loading state.
 *
 * Every page that waits on a document uses this, so the spinner sits in the
 * same place and at the same size whether the page is a Catalogue, a
 * Selection, the dashboard, a settings tab or a public view. The wrapper is
 * the status: the Loader itself is decorative once that is announced.
 */
const PageLoader: React.FC<PageLoaderProps> = ({ label = "Loading" }) => (
  <Center mih="50vh" role="status" aria-label={label}>
    <Loader aria-hidden="true" />
  </Center>
);

export default PageLoader;
