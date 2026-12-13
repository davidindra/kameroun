import { defineConfig } from "vitest/config";

// The build output goes into the wwwroot folder of the ASP.NET Core server.
export default defineConfig({
  build: {
    outDir: "../src/Kameroun/wwwroot",
    emptyOutDir: true,
    target: "es2022",
  },
  test: {
    include: ["src/**/*.test.ts"],
  },
});
