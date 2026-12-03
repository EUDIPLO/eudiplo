import { createWriteStream } from "node:fs";
import { rename, rm } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as WebReadableStream } from "node:stream/web";
import {
    TENANT_EXPORT_VARIANTS,
    type TenantExportCheck,
    type TenantExportVariant,
    verifyTenantExportFile,
} from "@eudiplo/config-format/tenant-export.js";
import { readStringFlag } from "../../options.js";
import { resolveInstance } from "../../services/instance-selection.js";
import type { CliConfig, CommandContext, ParsedArgs } from "../../types.js";

/**
 * `eudiplo export --all`: download the full export of the tenant to a file,
 * streamed to disk, then check it the way `export verify` does.
 */
export async function runExportAll(
    config: CliConfig,
    parsed: ParsedArgs,
    context: CommandContext,
): Promise<number> {
    if (parsed.flags.all !== true)
        throw new Error(
            "Name what to export: --all exports everything of the tenant.",
        );
    const [, instance] = resolveInstance(config, parsed);
    const token =
        readStringFlag(parsed.flags, "token") ?? context.env.EUDIPLO_TOKEN;
    if (!token)
        throw new Error(
            "An access token is required via --token or EUDIPLO_TOKEN.",
        );
    const variant = readStringFlag(parsed.flags, "variant");
    if (
        variant !== undefined &&
        !(TENANT_EXPORT_VARIANTS as readonly string[]).includes(variant)
    )
        throw new Error(
            `--variant must be one of ${TENANT_EXPORT_VARIANTS.join(", ")}.`,
        );
    const url = new URL("api/export", `${instance.url.replace(/\/$/, "")}/`);
    if (variant)
        url.searchParams.set("variant", variant as TenantExportVariant);
    const response = await context.fetch(url, {
        headers: { authorization: `Bearer ${token}` },
    });
    if (!response.ok || !response.body)
        throw new Error(
            `EUDIPLO API returned ${response.status}: ${await response.text()}`,
        );
    const output = resolvePath(
        readStringFlag(parsed.flags, "output") ?? "eudiplo-export.zip",
        context,
    );
    // Written next to the target and renamed once complete, so a broken
    // download never leaves a file under the final name.
    const partial = `${output}.partial`;
    try {
        await pipeline(
            Readable.fromWeb(response.body as WebReadableStream<Uint8Array>),
            createWriteStream(partial),
        );
        await rename(partial, output);
    } catch (error) {
        await rm(partial, { force: true });
        throw error;
    }
    context.stdout.write(`Exported to ${output}\n`);
    return report(await verifyTenantExportFile(output), context);
}

/**
 * `eudiplo export verify <file>`: check an export without EUDIPLO: each part
 * against the manifest's size, digest and count, and the event register's
 * hash chain. With `--manifest-sha256`, the manifest must be the one whose
 * digest was kept apart.
 */
export async function runExportVerify(
    parsed: ParsedArgs,
    context: CommandContext,
): Promise<number> {
    const file = parsed.positionals[0];
    if (!file) throw new Error("An export file is required.");
    const result = await verifyTenantExportFile(resolvePath(file, context), {
        expectedManifestSha256: readStringFlag(parsed.flags, "manifest-sha256"),
    });
    return report(result, context);
}

function report(result: TenantExportCheck, context: CommandContext): number {
    const { manifest } = result;
    if (result.valid && manifest) {
        context.stdout.write(
            `Valid: ${printable(manifest.variant)} export of tenant ${printable(manifest.tenantId)}, written by EUDIPLO ${printable(manifest.instanceVersion)} at ${printable(manifest.completedAt)}\n`,
        );
        for (const part of manifest.parts) {
            context.stdout.write(
                `  ${printable(part.file).padEnd(22)} ${printable(part.count).padStart(8)} records  sha256 ${printable(part.sha256)}\n`,
            );
        }
        context.stdout.write(
            `Event register head: ${printable(manifest.eventRegister.headHash ?? "-")} (sequence ${printable(manifest.eventRegister.lastSequence ?? "-")})\n`,
        );
        context.stdout.write(
            `Manifest sha256: ${result.manifestSha256} (keep it apart to detect a rewritten manifest)\n`,
        );
        return 0;
    }
    for (const problem of result.problems)
        context.stderr.write(`Invalid: ${printable(problem)}\n`);
    for (const part of result.parts) {
        if (!part.valid)
            context.stderr.write(
                `Invalid: ${printable(part.file)}: ${printable(part.problems.join(", "))}\n`,
            );
    }
    const chainError = result.events?.chain.error;
    if (chainError)
        context.stderr.write(
            `Invalid: events.jsonl: ${printable(chainError.problem)} at sequence ${printable(chainError.sequence)}: ${printable(chainError.message)}\n`,
        );
    return 1;
}

/**
 * A value read from the archive, without control characters, so a crafted
 * archive cannot rewrite the terminal output with escape sequences.
 */
export function printable(value: unknown): string {
    return String(value).replace(/[\u0000-\u001f\u007f-\u009f]/g, "?");
}

function resolvePath(value: string, context: CommandContext): string {
    return isAbsolute(value) ? value : join(context.cwd, value);
}
