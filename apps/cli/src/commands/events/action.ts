import { createReadStream } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import { basename, isAbsolute, join } from "node:path";
import { createInterface } from "node:readline";
import { atomicWriteFile } from "@eudiplo/config-format/config-io.js";
import {
    type EventCheckpoint,
    type EventCheckpointCheck,
    eventCheckpointFileName,
    isEventCheckpointFileName,
    verifyEventCheckpoint,
    verifyEventExportWithCheckpoints,
} from "@eudiplo/config-format/event-checkpoint.js";
import { verifyEventExport } from "@eudiplo/config-format/event-register.js";
import { readStringFlag } from "../../options.js";
import { requestInstance } from "../../services/instance-request.js";
import { resolveInstance } from "../../services/instance-selection.js";
import type { CliConfig, CommandContext, ParsedArgs } from "../../types.js";
import { printable } from "../shared.js";

/** Checkpoint problems printed one by one; a rewritten register has many. */
const MAX_PROBLEMS = 20;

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
    const response = await requestInstance(context, url, {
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
 * `headHash` of the previous export. With `--checkpoints`, the events must
 * also be the ones the backend attested in signed checkpoints.
 */
export async function runEventsVerify(
    parsed: ParsedArgs,
    context: CommandContext,
): Promise<number> {
    const file = parsed.positionals[0];
    if (!file) throw new Error("An export file is required.");
    const checkpointPath = readStringFlag(parsed.flags, "checkpoints");
    const checkpointKeys = readStringFlag(parsed.flags, "checkpoint-key");
    // The key in a checkpoint proves nothing by itself, and a key without
    // checkpoints would look like a check that did not take place.
    if (Boolean(checkpointPath) !== Boolean(checkpointKeys))
        throw new Error("--checkpoints and --checkpoint-key go together.");
    const options = {
        expectedPrevHash: readStringFlag(parsed.flags, "prev-hash"),
    };
    if (!checkpointPath || !checkpointKeys)
        return report(
            await verifyEventExport(readLines(file, context), options),
            context,
        );

    const { checkpoints, errors } = await readCheckpoints(
        resolvePath(checkpointPath, context),
        checkpointKeys.split(","),
    );
    const result = await verifyEventExportWithCheckpoints(
        readLines(file, context),
        checkpoints,
        options,
    );
    for (const problem of result.checkpoints?.problems ?? []) {
        const place =
            problem.sequence === null ? "" : ` at sequence ${problem.sequence}`;
        errors.push(`${problem.problem}${place}: ${problem.message}`);
    }
    for (const error of errors.slice(0, MAX_PROBLEMS))
        context.stderr.write(`Invalid: ${printable(error)}\n`);
    if (errors.length > MAX_PROBLEMS)
        context.stderr.write(
            `Invalid: ${errors.length - MAX_PROBLEMS} more problems\n`,
        );
    if (!result.checkpoints) return report(result.export, context);
    if (errors.length > 0) return 1;
    report(result.export, context);
    reportCheckpoints(result.checkpoints, context);
    return 0;
}

/** The file's lines; iterate at once, lines read before that are lost. */
function readLines(
    file: string,
    context: CommandContext,
): AsyncIterable<string> {
    return createInterface({
        input: createReadStream(resolvePath(file, context), "utf8"),
        crlfDelay: Number.POSITIVE_INFINITY,
    });
}

/**
 * The checkpoints of a file, or of every `.jwt` file below a folder, and an
 * error for each one that does not verify.
 */
async function readCheckpoints(
    path: string,
    trustedThumbprints: string[],
): Promise<{ checkpoints: EventCheckpoint[]; errors: string[] }> {
    const files = (await stat(path)).isDirectory()
        ? (await readdir(path, { recursive: true }))
              .filter((name) => name.endsWith(".jwt"))
              .sort()
              .map((name) => join(path, name))
        : [path];
    const checkpoints: EventCheckpoint[] = [];
    const errors: string[] = [];
    for (const file of files) {
        try {
            const checkpoint = await verifyEventCheckpoint(
                await readFile(file, "utf8"),
                trustedThumbprints,
            );
            // Another checkpoint under the name of an earlier one would hide
            // it: a download of a versioned bucket holds the newest version.
            const name = eventCheckpointFileName(checkpoint);
            if (
                isEventCheckpointFileName(basename(file)) &&
                basename(file) !== name
            )
                throw new Error(`it is the checkpoint ${name}`);
            checkpoints.push(checkpoint);
        } catch (error) {
            errors.push(`checkpoint ${file}: ${(error as Error).message}`);
        }
    }
    return { checkpoints, errors };
}

function reportCheckpoints(
    check: EventCheckpointCheck,
    context: CommandContext,
): void {
    const { matched, lastMatched, beforeExport, afterExport } = check;
    context.stdout.write(
        `Checkpoints: ${matched} match, the last one at sequence ${lastMatched!.sequence}, signed ${new Date(lastMatched!.iat * 1000).toISOString()}\n`,
    );
    if (beforeExport + afterExport > 0)
        context.stdout.write(
            `Not covered by this export: ${beforeExport} checkpoints before its first event, ${afterExport} after its last\n`,
        );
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
