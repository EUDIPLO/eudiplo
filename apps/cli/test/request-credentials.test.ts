import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { schemaUrl } from "@eudiplo/config-format/config-format.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runCli } from "../src/runtime.js";
import type { CommandContext } from "../src/types.js";

const fingerprint = "a".repeat(64);

/** One command per request to the instance whose failure is reported. */
const commands: string[][] = [
    ["config", "operations"],
    ["config", "recover", "op-1", "--confirm-worker-stopped"],
    ["config", "export"],
    ["config", "export", "--output", "bundle.json"],
    ["config", "export", "--output", "acme/"],
    ["config", "pull", "tenant", "--yes"],
    ["config", "plan", "bundle.json"],
    ["config", "plan", "tenant"],
    ["config", "import", "bundle.json", "--plan-fingerprint", fingerprint],
    ["events", "export"],
    ["export", "--all"],
    ["status-lists", "reconcile"],
    ["session", "list"],
];

describe("requests to an instance URL with credentials", () => {
    let cwd: string;
    let output: { stdout: string; stderr: string };
    let context: CommandContext;

    beforeEach(async () => {
        cwd = await mkdtemp(join(tmpdir(), "request-credentials-"));
        await writeFile(join(cwd, "bundle.json"), "{}");
        await writeTenant({ name: "Acme" });
        output = { stdout: "", stderr: "" };
        context = {
            cwd,
            installationMethod: "npm",
            env: {
                EUDIPLO_CLI_CONFIG: join(cwd, "config.json"),
                EUDIPLO_TOKEN: "test-token",
            },
            stdout: {
                write: (text: string) => ((output.stdout += text), true),
            },
            stderr: {
                write: (text: string) => ((output.stderr += text), true),
            },
            // The real fetch: it rejects a URL with credentials before any
            // network access, and names the full URL in the error.
            fetch,
        };
    });
    afterEach(async () => {
        await rm(cwd, { recursive: true, force: true });
    });

    async function writeTenant(spec: unknown): Promise<void> {
        await mkdir(join(cwd, "tenant"), { recursive: true });
        await writeFile(
            join(cwd, "tenant", "info.json"),
            JSON.stringify({
                $schema: schemaUrl("Tenant"),
                metadata: { generation: 1 },
                spec,
            }),
        );
    }

    async function useInstance(url: string): Promise<void> {
        await writeFile(
            join(cwd, "config.json"),
            JSON.stringify({
                defaultInstance: "test",
                instances: { test: { target: "external", url } },
            }),
        );
    }

    describe.each([
        ["as usual", "https://user:secret@example.invalid"],
        // The URL parser rewrites these, so the configured text differs from
        // the URL that is requested.
        ["without slashes", "https:user:secret@example.invalid/"],
        ["with a raw @", "https://user:p@secret@example.invalid"],
    ])("written %s", (_, url) => {
        it.each(commands.map((args) => [args.join(" "), args] as const))(
            "%s masks them in the error",
            async (_name, args) => {
                await useInstance(url);

                expect(await runCli([...args], context)).toBe(1);

                expect(output.stdout + output.stderr).not.toContain("secret");
                expect(output.stderr).toContain(
                    "Request cannot be constructed from a URL that includes credentials: https://***@example.invalid/api/",
                );
            },
        );

        it("config plan masks them when the folder is not sent", async () => {
            await useInstance(url);
            await writeTenant({ name: 1 });

            expect(await runCli(["config", "plan", "tenant"], context)).toBe(1);

            expect(output.stdout + output.stderr).not.toContain("secret");
            expect(output.stderr).toContain(
                "Not sent to https://***@example.invalid",
            );
        });
    });

    it.each(commands.map((args) => [args.join(" "), args] as const))(
        "%s keeps the text of other request errors",
        async (_name, args) => {
            await useInstance("https://example.invalid");
            context.fetch = async () => {
                throw new TypeError("fetch failed");
            };

            expect(await runCli([...args], context)).toBe(1);

            expect(output.stderr).toMatch(/(^|: )fetch failed\n$/);
        },
    );
});
