/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_NELA_E2E?: string;
  readonly VITE_NELA_E2E_BRIDGE_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
