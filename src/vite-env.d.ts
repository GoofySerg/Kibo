/// <reference types="vite/client" />

import type { KiboApi } from "./types";

declare global {
  interface Window {
    kibo: KiboApi;
  }
}
