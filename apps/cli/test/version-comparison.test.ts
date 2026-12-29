import { beforeEach, describe, expect, it, vi } from "vitest";
import { versionStatus } from "../src/commands/version/action.js";
import type { CommandContext } from "../src/types.js";

// A fixed installed version, because a release rewrites the real one.
const installed = vi.hoisted(() => ({ name: "@eudiplo/cli", version: "" }));
vi.mock("../package.json", () => ({ default: installed }));

function contextWithRelease(version: string): CommandContext {
    return {
        installationMethod: "npm",
        fetch: async () => Response.json({ version }),
    } as unknown as CommandContext;
}

describe("version comparison", () => {
    beforeEach(() => {
        installed.version = "10.9.9";
    });

    it.each([
        ["10.9.9", "up-to-date"],
        ["10.9.10", "update-available"],
        ["10.10.0", "update-available"],
        ["11.0.0", "update-available"],
        ["10.9.8", "ahead"],
        ["10.8.10", "ahead"],
        ["9.10.10", "ahead"],
    ])("compares release %s with 10.9.9 as %s", async (release, status) => {
        const json = await versionStatus(contextWithRelease(release), "json");
        expect(JSON.parse(json)).toEqual({
            name: "@eudiplo/cli",
            currentVersion: "10.9.9",
            latestVersion: release,
            status,
        });
    });

    it.each([
        ["10.9.9", "up-to-date"],
        ["10.9.10", "update-available"],
    ])(
        "compares release %s with a pre-release build",
        async (release, status) => {
            installed.version = "10.9.9-main.abc1234";
            const json = await versionStatus(
                contextWithRelease(release),
                "json",
            );
            expect(JSON.parse(json)).toEqual({
                name: "@eudiplo/cli",
                currentVersion: "10.9.9-main.abc1234",
                latestVersion: release,
                status,
            });
        },
    );

    it("names an unrecognized installed version", async () => {
        installed.version = "main";
        const context = contextWithRelease("99.0.0");

        expect(await versionStatus(context, "text")).toBe(
            '@eudiplo/cli main\nlatest unavailable: unrecognized installed version "main"',
        );
        expect(JSON.parse(await versionStatus(context, "json"))).toEqual({
            name: "@eudiplo/cli",
            currentVersion: "main",
            latestVersion: null,
            status: "unavailable",
        });
    });
});
