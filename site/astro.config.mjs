import { defineConfig } from "astro/config"
import react from "@astrojs/react"
import tailwindcss from "@tailwindcss/vite"

// GitHub Pages serves this at its custom domain (Settings > Pages).
export default defineConfig({
  site: "https://opencode-shelves.t128n.dev",
  integrations: [react()],
  vite: { plugins: [tailwindcss()] },
})
