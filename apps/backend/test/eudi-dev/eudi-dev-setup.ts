/**
 * eudi-dev wallet container for interoperability tests.
 *
 * eudi-dev (https://github.com/eudi-dev/eudi-dev) is an independent test
 * wallet with an HTTP API. It runs in debug mode with its HAIP and ARF checks
 * on, so every flow continues and reports what the wallet finds wrong with
 * EUDIPLO in `findings`.
 *
 * The container listens on the same port inside and outside, so the base URL
 * it puts into its trusted lists and status lists is reachable from the
 * backend on the host. The backend is reachable from the container as
 * host.testcontainers.internal:3000 (TestContainers.exposeHostPorts).
 */

import {
    GenericContainer,
    type StartedTestContainer,
    TestContainers,
    Wait,
} from "testcontainers";

/** Pinned release; bump on purpose so a new wallet release cannot break CI unseen. */
export const EUDI_DEV_IMAGE = "ghcr.io/eudi-dev/eudi-dev:v3.13.0";

const EUDI_DEV_PORT = Number(process.env.EUDI_DEV_PORT ?? 18085);

/** Base URL of the wallet API, as seen from the host. */
export const EUDI_DEV_URL = `http://localhost:${EUDI_DEV_PORT}`;

export async function startEudiDevWallet(): Promise<StartedTestContainer> {
    await TestContainers.exposeHostPorts(3000);

    return new GenericContainer(EUDI_DEV_IMAGE)
        .withEnvironment({
            EUDI_DEV_PORT: String(EUDI_DEV_PORT),
            EUDI_DEV_BASE_URL: EUDI_DEV_URL,
            // Hold only the credentials EUDIPLO issues, so every DCQL query
            // has exactly one match.
            EUDI_DEV_PID: "false",
            // Report violations and continue, so one run lists all findings.
            EUDI_DEV_MODE: "debug",
            // --arf turns on --haip too.
            EUDI_DEV_ARF: "true",
        })
        .withExposedPorts({ container: EUDI_DEV_PORT, host: EUDI_DEV_PORT })
        .withWaitStrategy(
            Wait.forHttp("/api/version", EUDI_DEV_PORT).forStatusCode(200),
        )
        .start();
}
