#!/usr/bin/env node
/**
 * Fails when packages/eudiplo-sdk-core/src/api differs from what the OpenAPI
 * document of the built backend generates. Expects `apps/backend/dist` to be
 * up to date; `pnpm sdk:check` builds it first.
 *
 * Starts its own backend on a free port with a scratch data folder and
 * generates into a scratch folder, so it neither talks to a running
 * development backend nor changes the working tree.
 */
import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const backendMain = resolve(root, "apps/backend/dist/main.js");
const sdk = resolve(root, "packages/eudiplo-sdk-core");
const committed = "packages/eudiplo-sdk-core/src/api";
const START_TIMEOUT_MS = 60_000;

function freePort() {
  return new Promise((resolvePort, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, () => {
      const { port } = server.address();
      server.close(() => resolvePort(port));
    });
  });
}

function startBackend(scratch, port, logFile) {
  const log = openSync(logFile, "w");
  return spawn(process.execPath, [backendMain], {
    // Not apps/backend, and no inherited variables: a developer's .env or
    // shell settings must not change the result.
    cwd: scratch,
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      PORT: String(port),
      FOLDER: join(scratch, "data"),
      CONFIG_IMPORT_MODE: "disabled",
      DB_SYNCHRONIZE: "true",
      DB_MIGRATIONS_RUN: "false",
      // Neither send telemetry to a local collector nor wait for one on exit.
      OTEL_SDK_DISABLED: "true",
      // Test values for a backend that lives for a few seconds.
      MASTER_SECRET: "sdk-check-master-secret-do-not-use-in-production",
      AUTH_CLIENT_ID: "sdk-check-client",
      AUTH_CLIENT_SECRET: "sdk-check-secret",
      ENCRYPTION_KEY: "0123456789abcdef".repeat(4),
    },
    stdio: ["ignore", log, log],
  });
}

const hasExited = (child) =>
  child.exitCode !== null || child.signalCode !== null;

async function waitForSpec(backend, url) {
  const deadline = Date.now() + START_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (hasExited(backend)) throw new Error("The backend stopped on startup.");
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(10_000) });
      // Checked again: if our backend lost the port, another process answered.
      if (response.ok && !hasExited(backend)) return;
    } catch {
      // Not listening yet.
    }
    await new Promise((done) => setTimeout(done, 250));
  }
  throw new Error(`The backend did not serve ${url} in time.`);
}

async function stop(child) {
  if (hasExited(child)) return;
  const exited = new Promise((done) => child.once("exit", done));
  child.kill("SIGTERM");
  const timer = setTimeout(() => child.kill("SIGKILL"), 10_000);
  await exited;
  clearTimeout(timer);
}

/** `result.error` is set when the command could not be started at all. */
const commandFailed = (name, result) =>
  new Error(`${name} failed${result.error ? `: ${result.error.message}` : "."}`);

async function main() {
  if (!existsSync(backendMain))
    throw new Error("The backend is not built. Run pnpm sdk:check.");

  const scratch = mkdtempSync(join(tmpdir(), "eudiplo-sdk-check-"));
  const logFile = join(scratch, "backend.log");
  const generated = join(scratch, "api");
  mkdirSync(join(scratch, "data"));
  let backend;
  try {
    const port = await freePort();
    const url = `http://localhost:${port}/api/docs-json`;
    backend = startBackend(scratch, port, logFile);
    try {
      await waitForSpec(backend, url);
    } catch (error) {
      console.error(readFileSync(logFile, "utf8"));
      throw error;
    }

    const generation = spawnSync(
      "pnpm",
      ["exec", "openapi-ts", "-i", url, "-o", generated],
      { cwd: sdk, stdio: "inherit" },
    );
    if (generation.status !== 0) throw commandFailed("openapi-ts", generation);

    // 0: equal, 1: different, anything else: git itself failed.
    const diff = spawnSync(
      "git",
      ["diff", "--no-index", "--stat", "--patch", "--", committed, generated],
      { cwd: root, stdio: "inherit" },
    );
    if (diff.status === 1)
      throw new Error(
        `${committed} does not match the backend's OpenAPI document (diff above).\n` +
          "Start the backend of this branch (pnpm dev:backend), run pnpm gen:sdk and commit the result.",
      );
    if (diff.status !== 0) throw commandFailed("git diff", diff);
  } finally {
    if (backend) await stop(backend);
    rmSync(scratch, { recursive: true, force: true });
  }
  console.log("The SDK matches the backend's OpenAPI document.");
}

try {
  await main();
} catch (error) {
  console.error(`\n${error.message}`);
  process.exitCode = 1;
}
