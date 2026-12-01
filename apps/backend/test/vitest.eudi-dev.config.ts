import { defineConfig } from "vitest/config";
import oidfConfig from "./vitest.oidf.config.js";

/**
 * Interoperability tests with the eudi-dev wallet. Same backend setup as the
 * OIDF suite: HTTPS on port 3000, reachable from containers as
 * host.testcontainers.internal:3000.
 */
export default defineConfig({
    ...oidfConfig,
    test: {
        ...oidfConfig.test,
        include: ["**/eudi-dev/*.e2e-spec.ts"],
        // A test runs a whole issuance or presentation with the wallet.
        testTimeout: 60_000,
        // Fails fast when port 3000 is taken and detects Docker.
        globalSetup: ["./test/global-setup.ts"],
        // Ignores apps/backend/.env so developer settings do not leak in.
        setupFiles: ["./test/setup-e2e.ts"],
    },
});
