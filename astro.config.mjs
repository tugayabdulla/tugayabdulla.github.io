import { defineConfig } from "astro/config";
import sitemap from "@astrojs/sitemap";

export default defineConfig({
  site: "https://tugayabdulla.github.io",
  integrations: [sitemap()],
});
