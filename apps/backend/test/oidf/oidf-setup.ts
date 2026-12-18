/**
 * OIDF Test Setup
 *
 * This file provides setup and teardown hooks for OIDF conformance tests.
 * It manages TestContainers for the OIDF conformance suite (MongoDB, server, httpd).
 *
 * Usage in test files:
 *   import { useOidfContainers } from "./oidf-setup.js";
 *   useOidfContainers();
 *
 * Note: TestContainers.exposeHostPorts() starts an SSH container that maintains
 * a persistent connection. This must run in the same context as the test workers
 * (not in globalSetup), which is why we use beforeAll/afterAll hooks.
 */

import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { type AddressInfo, createServer } from "node:net";
import { dirname, resolve } from "node:path";
import {
    GenericContainer,
    Network,
    type StartedNetwork,
    type StartedTestContainer,
    TestContainers,
    Wait,
} from "testcontainers";
import { afterAll, beforeAll } from "vitest";

const TEST_DB_PATH = resolve(__dirname, "../../../tmp/service.db");
const OIDF_LIFECYCLE_STATE_KEY = "__eudiploOidfLifecycleState__";

type OidfLifecycleState = {
    setupPromise?: Promise<void>;
    teardownPromise?: Promise<void>;
    started: boolean;
    exitHooksRegistered: boolean;
};

/**
 * Path inside the OIDF nginx image where the self-signed server certificate
 * lives. Pinned to the upstream nginx image used in FAPI_IMAGE / HTTP_IMAGE
 * (registry.gitlab.com/openid/conformance-suite/nginx) which terminates TLS
 * for the conformance test runner. Update if the upstream image relocates it.
 */
const OIDF_HTTPD_CERT_PATH_IN_CONTAINER = "/etc/ssl/certs/nginx-selfsigned.crt";

/**
 * Filesystem location where the extracted OIDF httpd CA cert is written so
 * tests can configure their HTTPS agents with it.
 */
const OIDF_HTTPD_CA_HOST_PATH = resolve(
    __dirname,
    "../../tmp/oidf-httpd-ca.pem",
);

/**
 * Path to the local backend's self-signed cert used for the e2e server on
 * https://localhost:3000. Re-exported so test files can configure their HTTPS
 * agents without hard-coding the relative path.
 */
export const BACKEND_TEST_CA_PATH = resolve(__dirname, "../cert.pem");

/**
 * Path to the OIDF httpd server cert extracted from the running container in
 * setupOidfContainers(). Test files should pass this to https.Agent via
 * { ca: readFileSync(OIDF_HTTPD_CA_PATH) } when talking to the conformance
 * suite httpd (port 8443). Available only after setupOidfContainers() runs.
 */
export const OIDF_HTTPD_CA_PATH = OIDF_HTTPD_CA_HOST_PATH;

/**
 * Host port of the suite's nginx front end. The suite's base URL must use the
 * same port, so it cannot be a random mapped port. Set OIDF_HTTPD_PORT when
 * 8443 is taken on the Docker host.
 */
export const OIDF_HTTPD_PORT = Number(process.env.OIDF_HTTPD_PORT ?? 8443);

const TAG = "release-v5.3.5";

const FAPI_IMAGE = `registry.gitlab.com/openid/conformance-suite:${TAG}`;
const HTTP_IMAGE = `registry.gitlab.com/openid/conformance-suite/nginx:${TAG}`;

let network: StartedNetwork | undefined;
let mongoDb: StartedTestContainer | undefined;
let containerServer: StartedTestContainer | undefined;
let containerHttp: StartedTestContainer | undefined;

function getOidfLifecycleState(): OidfLifecycleState {
    const runtime = globalThis as typeof globalThis & {
        [OIDF_LIFECYCLE_STATE_KEY]?: OidfLifecycleState;
    };

    runtime[OIDF_LIFECYCLE_STATE_KEY] ??= {
        started: false,
        exitHooksRegistered: false,
    };

    return runtime[OIDF_LIFECYCLE_STATE_KEY];
}

function shouldTeardownContainersPerFile(): boolean {
    const raw =
        process.env.OIDF_TEARDOWN_PER_FILE ??
        process.env.VITE_OIDF_TEARDOWN_PER_FILE;
    return raw !== "0" && raw !== "false";
}

function registerProcessExitHooks(state: OidfLifecycleState): void {
    if (state.exitHooksRegistered) {
        return;
    }
    state.exitHooksRegistered = true;

    const cleanup = () => {
        if (state.teardownPromise || !state.started) {
            return;
        }

        state.teardownPromise = teardownOidfContainers()
            .catch((error) => {
                console.error(
                    "Failed to teardown OIDF containers on exit:",
                    error,
                );
            })
            .finally(() => {
                state.started = false;
                state.setupPromise = undefined;
                state.teardownPromise = undefined;
            });
    };

    process.once("beforeExit", cleanup);
    process.once("SIGINT", cleanup);
    process.once("SIGTERM", cleanup);
}

export function shouldExportOidfLogs(): boolean {
    const raw =
        process.env.OIDF_EXPORT_LOGS ?? process.env.VITE_OIDF_EXPORT_LOGS;
    return raw !== "0" && raw !== "false";
}

/** A TCP port that is free on this host right now. */
function freePort(): Promise<number> {
    return new Promise((resolvePort, reject) => {
        const server = createServer();
        server.once("error", reject);
        server.listen(0, () => {
            const { port } = server.address() as AddressInfo;
            server.close(() => resolvePort(port));
        });
    });
}

/**
 * Setup OIDF containers - starts MongoDB, server, and httpd containers
 */
async function setupOidfContainers(): Promise<void> {
    try {
        await TestContainers.exposeHostPorts(3000);
        await TestContainers.exposeHostPorts(OIDF_HTTPD_PORT);

        // Create a custom network for container communication
        network = await new Network().start();

        const projectLabels = {
            "com.docker.compose.project": "fapi-test-suite",
        };

        // Start MongoDB first (dependency for server)
        mongoDb = await new GenericContainer("mongo:6.0.13")
            .withNetwork(network)
            .withNetworkAliases("mongodb")
            .withName("fapi-test-suite-mongodb")
            .withLabels(projectLabels)
            .start();
        console.log("MongoDB container started");

        // Start the FAPI test suite server (depends on MongoDB)
        console.log("Starting FAPI test suite server container...");
        // The suite's mDOC document signers name the CRL of its IACA over
        // plain http (`/mdoc-iaca.crl` under base_http_url); nginx only
        // speaks https, so the server's own http port is published, as in
        // the suite's docker-compose.yml.
        const serverHttpPort = await freePort();
        containerServer = await new GenericContainer(FAPI_IMAGE)
            .withNetwork(network)
            .withNetworkAliases("server")
            .withName("fapi-test-suite-server")
            .withLabels(projectLabels)
            .withExposedPorts({ container: 8080, host: serverHttpPort })
            .withEntrypoint([
                "java",
                "-jar",
                "/server/fapi-test-suite.jar",
                "-Djdk.tls.maxHandshakeMessageSize=65536",
                `--fintechlabs.base_url=https://host.testcontainers.internal:${OIDF_HTTPD_PORT}`,
                `--fintechlabs.base_http_url=http://host.testcontainers.internal:${serverHttpPort}`,
                "--fintechlabs.devmode=true",
            ])
            .withWaitStrategy(Wait.forLogMessage(/.*Started Application in.*/))
            .start();
        console.log("FAPI test suite server container started");

        // Start httpd (depends on server)
        containerHttp = await new GenericContainer(HTTP_IMAGE)
            .withNetwork(network)
            .withName("fapi-test-suite-httpd")
            .withLabels(projectLabels)
            .withEnvironment({
                OIDC_GITLAB_CLIENTID: "fapi-test-suite-client",
                OIDC_GITLAB_CLIENTSECRET: "fapi-test-suite-secret",
            })
            .withExposedPorts({
                container: 8443,
                host: OIDF_HTTPD_PORT,
            })
            .withWaitStrategy(Wait.forListeningPorts())
            .start();

        // Store the mapped port for tests
        const httpdPort = containerHttp.getMappedPort(8443);
        process.env.FAPI_TEST_URL = `https://localhost:${httpdPort}`;
        console.log(`FAPI test URL set to ${process.env.FAPI_TEST_URL}`);

        // Extract the OIDF httpd server certificate so tests can validate the
        // TLS chain instead of disabling certificate verification entirely.
        // The cert lives inside the upstream nginx image at
        // OIDF_HTTPD_CERT_PATH_IN_CONTAINER.
        const certResult = await containerHttp.exec([
            "cat",
            OIDF_HTTPD_CERT_PATH_IN_CONTAINER,
        ]);
        if (certResult.exitCode !== 0) {
            throw new Error(
                `Failed to read OIDF httpd cert from ${OIDF_HTTPD_CERT_PATH_IN_CONTAINER} (exit ${certResult.exitCode}): ${certResult.stderr}`,
            );
        }
        mkdirSync(dirname(OIDF_HTTPD_CA_HOST_PATH), { recursive: true });
        writeFileSync(OIDF_HTTPD_CA_HOST_PATH, certResult.output);
        console.log(`OIDF httpd CA cert written to ${OIDF_HTTPD_CA_HOST_PATH}`);
    } catch (error) {
        console.error("Error during OIDF container setup:", error);
        // Clean up any containers that did start
        await teardownOidfContainers();
        throw error;
    }
}

/**
 * Teardown OIDF containers - stops all containers in reverse order
 */
async function teardownOidfContainers(): Promise<void> {
    console.log("Teardown for OIDF tests...");

    // Stop containers in reverse order of startup, with force removal
    try {
        if (containerHttp) {
            await containerHttp!.stop({ remove: true, removeVolumes: true });
            console.log("Stopped httpd container");
        }
    } catch (error) {
        console.error("Error stopping httpd:", error);
    }

    try {
        if (containerServer) {
            await containerServer!.stop({ remove: true, removeVolumes: true });
            console.log("Stopped server container");
        }
    } catch (error) {
        console.error("Error stopping server:", error);
    }

    try {
        if (mongoDb) {
            await mongoDb!.stop({ remove: true, removeVolumes: true });
            console.log("Stopped MongoDB container");
        }
    } catch (error) {
        console.error("Error stopping MongoDB:", error);
    }

    // Wait a moment for Docker to clean up network connections
    await new Promise((resolve) => setTimeout(resolve, 1000));

    try {
        if (network) {
            await network!.stop();
            console.log("Stopped network");
        }
    } catch (error) {
        // If network removal fails, it might still have endpoints - try to force cleanup
        console.error("Error stopping network (will retry):", error);
        try {
            await new Promise((resolve) => setTimeout(resolve, 2000));
            await network?.stop();
            console.log("Stopped network on retry");
        } catch (retryError) {
            console.error("Failed to stop network on retry:", retryError);
        }
    }

    containerHttp = undefined;
    containerServer = undefined;
    mongoDb = undefined;
    network = undefined;
}

/**
 * Delete the test database to ensure a fresh start
 */
function deleteTestDatabase(): void {
    try {
        rmSync(TEST_DB_PATH, { force: true });
        console.log("Deleted test database for fresh start");
    } catch (error) {
        console.error("Error deleting test database:", error);
    }
}

/**
 * Setup hook for OIDF tests - starts required containers
 */
async function setupOidfTest(): Promise<void> {
    console.log("Setting up OIDF test containers...");
    // Delete database to ensure fresh start for each test file.
    deleteTestDatabase();

    const state = getOidfLifecycleState();
    registerProcessExitHooks(state);

    state.setupPromise ??= (async () => {
        try {
            await setupOidfContainers();
            state.started = true;
        } catch (error) {
            console.error("Failed to setup OIDF containers:", error);
            state.setupPromise = undefined;
            throw error;
        }
    })();

    await state.setupPromise;
}

/**
 * Teardown hook for OIDF tests - stops containers
 */
async function teardownOidfTest(): Promise<void> {
    const state = getOidfLifecycleState();

    if (!state.started) {
        return;
    }

    if (!shouldTeardownContainersPerFile()) {
        console.log(
            "Keeping OIDF containers running for subsequent spec files; they will be cleaned up on process exit.",
        );
        return;
    }

    state.teardownPromise ??= teardownOidfContainers().finally(() => {
        state.started = false;
        state.setupPromise = undefined;
        state.teardownPromise = undefined;
    });

    await state.teardownPromise;
}

/**
 * Convenience function to register OIDF setup/teardown hooks
 * Call this at the top level of your OIDF test file
 */
export function useOidfContainers(): void {
    beforeAll(setupOidfTest, 300000); // 5 minute timeout
    afterAll(teardownOidfTest);
}
