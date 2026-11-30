import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
export default defineConfig({
  plugins: [react(), tailwindcss()],
  // Tailwind registers candidate-source dependencies beyond application code.
  // Reports and browser artifacts must not destroy an in-flight test document.
  // Real src/HTML/CSS changes retain their normal HMR/reload behavior.
  server: {watch: {ignored: ['**/docs/**', '**/artifacts/**', '**/test-results/**', '**/playwright-report/**']}},
});
