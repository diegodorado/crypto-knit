/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** '1' when built for Cloudflare, where /api/share makes short links (worker/index.ts). */
  readonly VITE_SHORT_LINKS?: string
}
