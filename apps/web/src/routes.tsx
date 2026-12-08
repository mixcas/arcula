import { redirect, type RouteObject } from "react-router-dom";
import LandingPage from "./components/landing/LandingPage";
import LoginPage from "./components/auth/LoginPage";
import ConsentPage from "./components/auth/ConsentPage";
import SignUpPage from "./components/auth/SignUpPage";
import ResetRequestPage from "./components/auth/ResetRequestPage";
import ResetPasswordPage from "./components/auth/ResetPasswordPage";
import InvitationPage from "./components/invitation/InvitationPage";
import ManagePage from "./components/manage/ManagePage";
import CataloguePage from "./components/manage/CataloguePage";
import ArtworkAddPage from "./components/manage/ArtworkAddPage";
import ArtworkEditPage from "./components/manage/ArtworkEditPage";
import CatalogueSettingsPage from "./components/manage/CatalogueSettingsPage";
import CsvImportPage from "./components/manage/import/CsvImportPage";
import NewCataloguePage from "./components/manage/catalogue/NewCataloguePage";
import DeletedArtworksPage from "./components/manage/catalogue/DeletedArtworksPage";
import SelectionsPage from "./components/manage/catalogue/SelectionsPage";
import SelectionPage from "./components/manage/catalogue/SelectionPage";
import ProfilePage from "./components/manage/ProfilePage";
import ManageLayout from "./components/manage/layout/ManageLayout";
import PublicLayout from "./components/layout/PublicLayout";
import PublicCataloguePage from "./components/catalogue/PublicCataloguePage";
import PublicArtworkPage from "./components/catalogue/PublicArtworkPage";
import PublicSelectionPage from "./components/catalogue/PublicSelectionPage";
import PublicSelectionArtworkPage from "./components/catalogue/PublicSelectionArtworkPage";
import { artworkLoader, catalogueLoader } from "./public/publicLoaders";
import {
  selectionArtworkLoader,
  selectionLoader,
} from "./public/publicSelectionLoaders";
import ProtectedRoute from "./components/ProtectedRoute";
import { LANDING_PALETTE } from "./components/landing/palette";
import RootRoute from "./RootRoute";
import {
  CataloguePdfBuilderRoute,
  CataloguePdfRoute,
  PdfImportRoute,
  SelectionPdfBuilderRoute,
  SelectionPdfRoute,
} from "./routePages";

/**
 * The app's route table, in React Router's data-route form.
 *
 * Exported rather than hidden behind a browser router so the server entry can
 * later build a static handler and static router from the same array; the
 * browser and the server must never grow two route tables. The paths and
 * their comments follow `docs/specs/page-metadata.md`.
 */
export const routes: RouteObject[] = [
  {
    element: <RootRoute />,
    children: [
      {
        // The home route is the one full-bleed public page: its sections own
        // their gutters and reach the window's edge, so the frame contributes
        // neither a max width nor padding. It is still a PublicLayout child,
        // which is what keeps the header from being the page's to remember.
        // The header wears the landing page's paper, not the app's grey: `/`
        // is the product's public face and its sections are composed on that
        // surface. The auth pages keep the grey their forms were designed
        // against.
        element: (
          <PublicLayout
            containerProps={{ fluid: true, px: 0 }}
            padding={0}
            headerBackground={LANDING_PALETTE.paper}
          />
        ),
        children: [{ path: "/", element: <LandingPage /> }],
      },
      {
        // The auth pages keep the narrow column: a form wants a measure, and
        // the landing page's full width would strand one.
        element: <PublicLayout />,
        children: [
          { path: "/login", element: <LoginPage /> },
          { path: "/signup", element: <SignUpPage /> },
          // The OAuth consent screen. Not wrapped in ProtectedRoute: the page
          // itself sends a signed-out visitor to /login with the signed query,
          // which is where the provider put it in the first place.
          { path: "/consent", element: <ConsentPage /> },
          // Password reset is two routes: the bare path asks for the address
          // (the door on sign-in), and the token path is the form the mail's
          // link lands on. An absent/expired token is the server's 400, not a
          // route miss.
          { path: "/reset-password", element: <ResetRequestPage /> },
          {
            path: "/reset-password/:token",
            element: <ResetPasswordPage />,
          },
          // The mail's invitation link. The token is the path segment the
          // preview, accept and decline calls all carry.
          { path: "/invite/:token", element: <InvitationPage /> },
        ],
      },

      // Protected Routes
      {
        path: "/manage",
        element: (
          <ProtectedRoute>
            <ManageLayout>
              <ManagePage />
            </ManageLayout>
          </ProtectedRoute>
        ),
      },
      {
        path: "/manage/catalogue/new",
        element: (
          <ProtectedRoute>
            <ManageLayout>
              <NewCataloguePage />
            </ManageLayout>
          </ProtectedRoute>
        ),
      },
      {
        path: "/manage/profile",
        element: (
          <ProtectedRoute>
            <ManageLayout>
              <ProfilePage />
            </ManageLayout>
          </ProtectedRoute>
        ),
      },
      {
        path: "/manage/catalogue/:catalogueId",
        element: (
          <ProtectedRoute>
            {/* xl, not the default container: the artwork table needs the
                width for its title, artist and action columns side by side. */}
            <ManageLayout containerProps={{ size: "xl" }}>
              <CataloguePage />
            </ManageLayout>
          </ProtectedRoute>
        ),
      },
      {
        path: "/manage/catalogue/:catalogueId/deleted",
        element: (
          <ProtectedRoute>
            {/* The Deleted view is its own deep-linkable page, at the
                catalogue's table width. */}
            <ManageLayout containerProps={{ size: "xl" }}>
              <DeletedArtworksPage />
            </ManageLayout>
          </ProtectedRoute>
        ),
      },
      {
        path: "/manage/catalogue/:catalogueId/artwork/add",
        element: (
          <ProtectedRoute>
            <ManageLayout>
              <ArtworkAddPage />
            </ManageLayout>
          </ProtectedRoute>
        ),
      },
      // The Catalogue's PDF builder. A manage page, so it stays behind
      // ProtectedRoute; the route component owns the lazy boundary and the
      // manage shell, exactly as the public viewers do.
      {
        path: "/manage/catalogue/:catalogueId/pdf",
        element: (
          <ProtectedRoute>
            <CataloguePdfBuilderRoute />
          </ProtectedRoute>
        ),
      },
      // A Catalogue's Selections: the list and one Selection's manage page.
      // Both need the xl width the ordered works list will use.
      {
        path: "/manage/catalogue/:catalogueId/selections",
        element: (
          <ProtectedRoute>
            <ManageLayout containerProps={{ size: "xl" }}>
              <SelectionsPage />
            </ManageLayout>
          </ProtectedRoute>
        ),
      },
      {
        path: "/manage/catalogue/:catalogueId/selection/:selectionId",
        element: (
          <ProtectedRoute>
            <ManageLayout containerProps={{ size: "xl" }}>
              <SelectionPage />
            </ManageLayout>
          </ProtectedRoute>
        ),
      },
      // The Selection's PDF builder: nested under its Catalogue, the same lazy
      // boundary as the Catalogue builder, and protected because it is a
      // member's configuration surface.
      {
        path: "/manage/catalogue/:catalogueId/selection/:selectionId/pdf",
        element: (
          <ProtectedRoute>
            <SelectionPdfBuilderRoute />
          </ProtectedRoute>
        ),
      },
      {
        path: "/manage/catalogue/:catalogueId/artwork/:artworkId",
        element: (
          <ProtectedRoute>
            <ManageLayout containerProps={{ size: "xl" }}>
              <ArtworkEditPage />
            </ManageLayout>
          </ProtectedRoute>
        ),
      },
      // The optional final segment names the tab — general, public, access,
      // data — and a bare address is what /settings/general looks like: the
      // page's canonicalisation effect lands old links there rather than a
      // redirect route.
      {
        path: "/manage/catalogue/:catalogueId/settings/:tab?",
        element: (
          <ProtectedRoute>
            <ManageLayout>
              <CatalogueSettingsPage />
            </ManageLayout>
          </ProtectedRoute>
        ),
      },
      {
        path: "/manage/catalogue/:catalogueId/import/csv",
        element: (
          <ProtectedRoute>
            <ManageLayout containerProps={{ fluid: true }}>
              <CsvImportPage />
            </ManageLayout>
          </ProtectedRoute>
        ),
      },
      // The PDF import is two addresses for one component: the bare path
      // selects a file, and the job path is what a refresh lands on. Both are
      // lazy so pdf.js stays out of the main bundle, and client-only so the
      // parser never enters the server graph.
      {
        path: "/manage/catalogue/:catalogueId/import/pdf",
        element: (
          <ProtectedRoute>
            <PdfImportRoute />
          </ProtectedRoute>
        ),
      },
      {
        path: "/manage/catalogue/:catalogueId/import/pdf/:jobId",
        element: (
          <ProtectedRoute>
            <PdfImportRoute />
          </ProtectedRoute>
        ),
      },
      // Public catalogue view. Both routes render the catalogue's skin; see
      // src/skins/registry.ts.
      {
        path: "/catalogue/:catalogueId",
        loader: catalogueLoader,
        element: <PublicCataloguePage />,
      },
      {
        path: "/catalogue/:catalogueId/artwork/:artworkId",
        loader: artworkLoader,
        element: <PublicArtworkPage />,
      },
      // A Selection's own address: public chrome, no ProtectedRoute. The page
      // decides access through the ordinary read, so a visitor lands on the
      // lock screen or the not-found state rather than /login.
      {
        path: "/selection/:selectionId",
        loader: selectionLoader,
        element: <PublicSelectionPage />,
      },
      {
        path: "/selection/:selectionId/artwork/:artworkId",
        loader: selectionArtworkLoader,
        element: <PublicSelectionArtworkPage />,
      },
      // A Selection's PDF viewer: the same client-only shape as the
      // Catalogue's, and public chrome for the same reason — the ordinary
      // reads decide.
      {
        path: "/selection/:selectionId/pdf",
        element: <SelectionPdfRoute />,
      },
      // The Catalogue PDF viewer. Public chrome: the route itself decides
      // access through the ordinary reads, never a ProtectedRoute.
      {
        path: "/catalogue/:catalogueId/pdf",
        element: <CataloguePdfRoute />,
      },

      // Redirect all other routes to homepage. This is a loader, not a
      // <Navigate>: navigation is a no-op on the server, so the catch-all has
      // to answer with a redirect before any element renders.
      {
        path: "*",
        loader: () => redirect("/"),
      },
    ],
  },
];
