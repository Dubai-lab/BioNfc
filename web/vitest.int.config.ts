import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

/** Integration tests against the running dev server + Supabase:  npm run test:api */
export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./", import.meta.url)),
      "server-only": fileURLToPath(new URL("./tests/server-only-stub.ts", import.meta.url)),
    },
  },
  test: { environment: "node", include: ["tests/**/*.int.ts"], testTimeout: 30_000, hookTimeout: 60_000, fileParallelism: false },
});
