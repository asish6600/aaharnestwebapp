import React from "react";
import ReactDOM from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import "@/index.css";
import App from "@/App";

if (typeof window !== "undefined") {
  window.addEventListener(
    "error",
    (e) => {
      if (
        e.error instanceof DOMException &&
        e.error.name === "DataCloneError" &&
        e.message &&
        e.message.includes("PerformanceServerTiming")
      ) {
        e.stopImmediatePropagation();
        e.preventDefault();
      }
    },
    true
  );
}

// admin.aaharnest.com serves the Admin Studio at its root; on the customer domain it
// lives under /studio. It is a separate, lazily-loaded bundle sharing only the backend.
const StudioApp = React.lazy(() => import("@/studio/StudioApp"));
const host = window.location.hostname;
// Main site is the bare domain: send www visitors to aaharnest.com (path kept).
if (host === "www.aaharnest.com") window.location.replace(`https://aaharnest.com${window.location.pathname}${window.location.search}${window.location.hash}`);
const isAdminHost = host.startsWith("admin.") || host === (process.env.REACT_APP_ADMIN_HOST || "__none__");
const isStudio = isAdminHost || window.location.pathname === "/studio" || window.location.pathname.startsWith("/studio/");

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 60_000,
      refetchOnWindowFocus: false,
    },
  },
});

const root = ReactDOM.createRoot(document.getElementById("root"));
root.render(
  <React.StrictMode>
    <QueryClientProvider client={queryClient}>
      {isStudio ? (
        <React.Suspense fallback={null}><StudioApp basename={isAdminHost ? "" : "/studio"} /></React.Suspense>
      ) : (
        <App />
      )}
    </QueryClientProvider>
  </React.StrictMode>,
);
