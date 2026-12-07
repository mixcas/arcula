import React, { useMemo } from "react";
import { useLocation } from "react-router-dom";
import { useAuth } from "@/hooks/useAuth";
import { returnStateFor } from "@/utils/returnPath";
import { useClientRedirect } from "./useClientRedirect";

interface ProtectedRouteProps {
  children: React.ReactNode;
}

/**
 * The signed-out guard, as a browser transition.
 *
 * The server answers the page frame — a direct link to `/manage` is a real
 * address, not a route miss — and the effect sends an anonymous browser to the
 * login screen after hydration. The asked-for page travels in router state, so
 * signing in returns there instead of dropping the visitor at `/manage`.
 */
const ProtectedRoute: React.FC<ProtectedRouteProps> = ({ children }) => {
  const { currentUser } = useAuth();
  const location = useLocation();
  const state = useMemo(
    () => returnStateFor(location.pathname),
    [location.pathname],
  );

  useClientRedirect(currentUser ? null : "/login", { state });

  return <>{children}</>;
};

export default ProtectedRoute;
