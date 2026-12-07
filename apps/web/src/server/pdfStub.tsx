import React from "react";

/**
 * The server build's stand-in for a client-only PDF page.
 *
 * The PDF renderer and parser are browser-only, and the server never mounts
 * them: `ClientOnly` renders the fallback during SSR. The bundler would still
 * follow the lazy import, though, so the SSR build resolves the three page
 * modules here and neither package can enter the Lambda artifact. The stub is
 * never rendered; it exists to keep the graph closed.
 */
const ServerPdfStub: React.FC = () => null;

export default ServerPdfStub;
