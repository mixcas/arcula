import React from "react";
import { createBrowserRouter, RouterProvider } from "react-router-dom";
import { routes } from "./routes";

// One browser router for the module's lifetime. Creating it outside the
// component keeps a render from subscribing a second history listener; the
// route array itself is exported by `./routes` so the server entry can build a
// static router from the same table.
const router = createBrowserRouter(routes);

const App: React.FC = () => <RouterProvider router={router} />;

export default App;
