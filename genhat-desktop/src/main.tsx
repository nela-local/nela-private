import { Component, StrictMode, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import { applyTheme } from "./hooks/useTheme";
import App from "./App";
import { startNelaE2EBridge } from "./app/e2e/nelaE2eBridge";

(() => {
  try {
    const t = localStorage.getItem("nela:ux:theme:v1");
    const legacy = localStorage.getItem("nela-theme");
    if (t === "neon" || legacy === "dark") applyTheme("neon");
    else applyTheme("professional");
  } catch {
    applyTheme("professional");
  }
})();
import TourProviderRoot from "./components/TourProviderRoot";
import { TOURS } from "./tours";

startNelaE2EBridge();

class RootErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div
        style={{
          minHeight: "100vh",
          display: "grid",
          placeItems: "center",
          background: "#f4f4f8",
          color: "#1a2230",
          fontFamily: "Inter, sans-serif",
          padding: "2rem",
        }}
      >
        <div style={{ maxWidth: "32rem" }}>
          <h1 style={{ fontSize: "1.15rem", margin: "0 0 0.5rem" }}>NELA needs a reload</h1>
          <p style={{ margin: "0 0 1rem", lineHeight: 1.45 }}>
            The window hit a display error and stopped drawing. Reload to continue.
          </p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            style={{
              border: "1px solid #0b6bcb",
              background: "#0b6bcb",
              color: "#fff",
              borderRadius: "10px",
              padding: "0.45rem 0.9rem",
              fontWeight: 600,
              cursor: "pointer",
            }}
          >
            Reload NELA
          </button>
        </div>
      </div>
    );
  }
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <RootErrorBoundary>
      <TourProviderRoot tours={TOURS}>
        <App />
      </TourProviderRoot>
    </RootErrorBoundary>
  </StrictMode>
);
