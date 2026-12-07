import { useEffect } from "react";
import { useNavigate } from "react-router-dom";

/**
 * Redirect in the browser, never during the server render.
 *
 * `<Navigate>` is an effect, so on the server it renders nothing and the page
 * loses its frame. These guards answer the server with the page and move the
 * browser after hydration, keeping the router state a transition carries.
 */
export interface ClientRedirectOptions {
  replace?: boolean;
  state?: unknown;
}

export const useClientRedirect = (
  to: string | null,
  options?: ClientRedirectOptions,
): void => {
  const navigate = useNavigate();
  const replace = options?.replace ?? true;
  const state = options?.state;

  useEffect(() => {
    if (to === null) return;
    void navigate(to, { replace, state });
  }, [to, replace, state, navigate]);
};
