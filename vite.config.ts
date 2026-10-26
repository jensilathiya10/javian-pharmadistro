import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import path from "node:path";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: { alias: { "@": path.resolve(import.meta.dirname, "src") } },
  // each SQL test file boots its own in-process PostgreSQL (WASM); cap parallelism so a laptop doesn't run out of memory
  test: { include: ["tests/**/*.test.ts"], testTimeout: 60000, hookTimeout: 120000, maxWorkers: 3 },
});
