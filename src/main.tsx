import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import { MutationCache, QueryCache, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { reportIfDenied } from "./lib/deniedLog";
import { noteError } from "./lib/diagnostics";
import { classifyError } from "./lib/listState";
import { supabase } from "./lib/supabase";

let signingOut = false;
const onError = (e: unknown) => {
  noteError(e); reportIfDenied(e);
  if (classifyError(e) === "auth" && !signingOut) {          // expired or revoked session: end it locally; the router then sends the person to sign in and brings them back afterwards
    signingOut = true;
    void supabase.auth.signOut({ scope: "local" }).finally(() => { signingOut = false; });
  }
};
import App from "./App";
import "./index.css";

const queryClient = new QueryClient({
  queryCache: new QueryCache({ onError }),
  mutationCache: new MutationCache({ onError }),
  defaultOptions: { queries: { staleTime: 15_000, retry: 1, refetchOnWindowFocus: false } },
});

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <App />
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
);
