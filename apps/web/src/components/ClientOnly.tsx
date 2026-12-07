import React, { useSyncExternalStore, type ReactNode } from "react";

/**
 * Mounts its children only in the browser, after hydration.
 *
 * The server and the first client render show `fallback`, so a heavy client-only
 * module — the PDF renderer, the pdf.js parser — is never imported while
 * rendering the document. The effect flips the switch after hydration, which is
 * where the dynamic import may begin.
 *
 * A `React.lazy` component inside this boundary is safe: its import runs when
 * the lazy element first renders, not when the module that declares it loads.
 */
const subscribe = () => () => undefined;
const isMounted = () => true;
/** During hydration React reads the server snapshot; the first update flips
 *  to the browser value without a synchronous setState in an effect. */
const isMountedOnServer = () => false;

const ClientOnly: React.FC<{
  fallback: ReactNode;
  children: ReactNode;
}> = ({ fallback, children }) => {
  const mounted = useSyncExternalStore(subscribe, isMounted, isMountedOnServer);

  return <>{mounted ? children : fallback}</>;
};

export default ClientOnly;
