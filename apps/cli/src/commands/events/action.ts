import { createReadStream } from "node:fs";
import { isAbsolute, join } from "node:path";
import { createInterface } from "node:readline";
import { atomicWriteFile } from "@eudiplo/config-format/config-io.js";
import { verifyEventExport } from "@eudiplo/config-format/event-register.js";
import { readStringFlag } from "../../options.js";
import { resolveInstance } from "../../services/instance-selection.js";
import type { CliConfig, CommandContext, ParsedArgs } from "../../types.js";

/**
 * `eudiplo events export`: download the tenant's event register (or a time
 * range of it) as JSON Lines, then check it the way `events verify` does.
 */
export async function runEventsExport(
    config: CliConfig,
    parsed: ParsedArgs,
    context: CommandContext,
): Promise<number> {
    const [, instance] = resolveInstance(config, parsed);
    const token =
        readStringFlag(parsed.flags, "token") ?? context.env.EUDIPLO_TOKEN;
    if (!token)
        throw new Error(
            "An access token is required via --token or EUDIPLO_TOKEN.",
        );
    const url = new URL(
        "api/events/export",
        `${instance.url.replace(/\/$/, "")}/`,
    );
    for (const name of ["from", "to"]) {
        const value = readStringFlag(parsed.flags, name);
        if (value) url.searchParams.set(name, value);
    }
    const response = await context.fetch(url, {
        headers: { authorization: `Bearer ${token}` },
    });
    if (!response.ok)
        throw new Error(
            `EUDIPLO API returned ${response.status}: ${await response.text()}`,
        );
    const text = await response.text();
    const output = resolvePath(
        readStringFlag(parsed.flags, "output") ?? "eudiplo-events.jsonl",
        context,
    );
    await atomicWriteFile(output, text);
    const result = await verifyEventExport(text.split("\n"));
    context.stdout.write(
        `Exported ${result.manifest?.count ?? 0} events to ${output}\n`,
    );
    return report(result, context);
}

/**
 * `eudiplo events verify <file>`: check an export without EUDIPLO. The
 * chain must be intact and the manifest must match the events; with
 * `--prev-hash`, the first event must link to that hash, such as the
 * `headHash` of the previous export.
 */
export async function runEventsVerify(
    parsed: ParsedArgs,
    context: CommandContext,
): Promise<number> {
    const file = parsed.positionals[0];
    if (!file) throw new Error("An export file is required.");
    const lines = createInterface({
        input: createReadStream(resolvePath(file, context), "utf8"),
        crlfDelay: Number.POSITIVE_INFINITY,
    });
    const result = await verifyEventExport(lines, {
        expectedPrevHash: readStringFlag(parsed.flags, "prev-hash"),
    });
    return report(result, context);
}

function report(
    result: Awaited<ReturnType<typeof verifyEventExport>>,
    context: CommandContext,
): number {
    const { chain, manifest } = result;
    if (result.valid) {
        context.stdout.write(
            `Valid: ${chain.count} events of tenant ${manifest?.tenantId}, sequence ${chain.firstSequence ?? "-"} to ${chain.lastSequence ?? "-"}, head ${chain.headHash ?? "-"}\n`,
        );
        return 0;
    }
    if (!manifest) {
        context.stderr.write(
            "Invalid: the first line is not an event register manifest\n",
        );
    } else if (chain.error) {
        context.stderr.write(
            `Invalid: ${chain.error.problem} at sequence ${chain.error.sequence}: ${chain.error.message}\n`,
        );
    } else {
        context.stderr.write(
            `Invalid: the manifest does not match the events (${result.manifestMismatches.join(", ")})\n`,
        );
    }
    return 1;
}

function resolvePath(value: string, context: CommandContext): string {
    return isAbsolute(value) ? value : join(context.cwd, value);
}
