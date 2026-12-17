import { defineConfig } from "vite"

// served at ceiborg.com/pixinit/ (yarn build, FTP), or at the root on Cloudflare (yarn build:cf)
export default defineConfig({
  base: process.env.PIXINIT_BASE ?? "/pixinit/",
})
