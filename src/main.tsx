import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { AuthProvider } from "./auth/AuthContext";
import { BillingProvider } from "./billing/BillingContext";
import "./styles.css";

// BillingProvider depends on AuthProvider (it refetches usage when the signed-in
// user changes), so it must be nested inside it.
ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <AuthProvider>
      <BillingProvider>
        <App />
      </BillingProvider>
    </AuthProvider>
  </React.StrictMode>
);
