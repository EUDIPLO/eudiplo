import { mkdir, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { ConfigBundle } from "@eudiplo/config-format/config-bundle.js";
import { atomicWriteFile } from "@eudiplo/config-format/config-io.js";
import { readStringFlag } from "../../../options.js";
import type { CommandContext, ParsedArgs } from "../../../types.js";
import { confirm, printable } from "../../shared.js";
import {
    assertFolderContained,
    folderEnvironment,
    maskFilledValues,
} from "./folder-bundle.js";
import {
    type PullItem,
    planPull,
    type ResourceOwnership,
} from "./folder-pull.js";

/**
 * Longest value a diff line shows in full, counted on its JSON text; a
 * certificate is far longer.
 */
const MAX_SHOWN = 120;

function shown(value: unknown): { text: string; shortened: boolean } {
    if (value === undefined) return { text: "(absent)", shortened: false };
    const text = printable(JSON.stringify(value));
    return text.length > MAX_SHOWN
        ? {
              text: `${text.slice(0, MAX_SHOWN)}… (${text.length} characters)`,
              shortened: true,
          }
        : { text, shortened: false };
}

function describe(item: PullItem, context: CommandContext): void {
    const detached = item.detached ? ", detached" : "";
    const origin = item.resource
        ? ` (${printable(item.resource)}${detached})`
        : "";
    context.stdout.write(`${printable(item.file)}: ${item.state}${origin}\n`);
    for (const change of item.changes) {
        const before = shown(change.before);
        const after = shown(change.after);
        // Two long values that differ only past what is shown.
        const note =
            before.shortened && before.text === after.text
                ? " (the values differ further on)"
                : "";
        context.stdout.write(
            `  ${printable(change.path)}: ${before.text} -> ${after.text}${note}\n`,
        );
    }
    for (const path of item.kept)
        context.stdout.write(
            `  ${printable(path)}: local value kept; the instance does not export it\n`,
        );
    for (const { path, placeholder } of item.replaced)
        context.stderr.write(
            `${printable(item.file)} ${printable(path)}: the value of the instance replaces ${printable(placeholder)}: its variable is not named in --allow-env, or gives another value. To keep the placeholder, restore the line by hand.\n`,
        );
}

/**
 * A pull writes into an existing folder of the token's tenant, with no link
 * that leaves it.
 */
async function assertTenantFolder(
    tenantRoot: string,
    tenant: string,
): Promise<void> {
    const info = await stat(tenantRoot).catch(() => undefined);
    if (!info?.isDirectory())
        throw new Error(
            `Tenant folder not found: ${tenantRoot}. To write a new folder, use eudiplo config export --output <dir>/.`,
        );
    // The startup import takes the tenant from the folder name; a pull into
    // another tenant's folder would overwrite that tenant's files.
    if (basename(tenantRoot) !== tenant)
        throw new Error(
            `The folder is named ${basename(tenantRoot)}, but the token belongs to tenant ${printable(tenant)}. Pull into the folder of that tenant.`,
        );
    await assertFolderContained(tenantRoot);
}

/** Asks for each file and writes the ones confirmed. */
async function writeItems(
    pending: PullItem[],
    tenantRoot: string,
    parsed: ParsedArgs,
    context: CommandContext,
): Promise<PullItem[]> {
    const written: PullItem[] = [];
    for (const item of pending) {
        const agreed = await confirm(
            `${item.state === "new" ? "Write" : "Overwrite"} ${printable(item.file)}?`,
            "config pull",
            parsed,
            context,
        );
        if (!agreed || item.contents === undefined) continue;
        const target = join(tenantRoot, ...item.file.split("/"));
        await mkdir(dirname(target), { recursive: true });
        await atomicWriteFile(target, item.contents);
        written.push(item);
    }
    return written;
}

/** What is left to do with the files a pull wrote. */
function reportWritten(written: PullItem[], context: CommandContext): void {
    const required = written.flatMap((item) =>
        item.required.map((entry) => ({ file: item.file, ...entry })),
    );
    if (required.length)
        context.stdout.write(
            `${required.length} value(s) to supply before these files can be imported:\n`,
        );
    for (const entry of required)
        context.stdout.write(
            `  ${printable(entry.file)} ${printable(entry.path)}: ${printable(entry.value)} (${printable(entry.code)})\n`,
        );
    if (written.some((item) => item.detached))
        context.stdout.write(
            'Detached resources stay detached. Once the instance\'s CONFIG_FOLDER holds these files, reattach them (Reset to file under Settings > Config Portability) to make them file-managed again. A reattach gives a client with "secret": "!generate" a new secret and a key chain with "type": "regenerate" new keys.\n',
        );
}

/**
 * `config pull <tenant-folder>`: shows how the instance's configuration
 * differs from the files of a tenant folder and, after a confirmation per
 * file, writes the instance's version into the folder.
 */
export async function pullFolder(
    bundle: ConfigBundle,
    ownership: ResourceOwnership[],
    tenantRoot: string,
    parsed: ParsedArgs,
    context: CommandContext,
): Promise<number> {
    await assertTenantFolder(tenantRoot, bundle.manifest.tenant);

    const resources = parsed.positionals.slice(1);
    const all = parsed.flags.all === true;
    const check = parsed.flags.check === true;
    const folderEnv = folderEnvironment(
        readStringFlag(parsed.flags, "allow-env"),
        context.env,
    );
    const { items, warnings } = await planPull(
        bundle,
        ownership,
        tenantRoot,
        { all, resources },
        folderEnv.env,
    );
    for (const warning of warnings)
        context.stderr.write(`${printable(warning)}\n`);
    // A value of the instance can hold one the folder takes from the
    // environment; plan and import show the placeholder there too.
    for (const item of items)
        item.changes = maskFilledValues(item.changes, folderEnv.filled);
    if (!items.some((item) => item.resource)) {
        context.stdout.write(
            all || resources.length
                ? "The export holds no resources.\n"
                : "No detached resources. Use --all to compare every resource, or name resources as <Kind>/<id>.\n",
        );
    }

    const pending = items.filter((item) => item.state !== "unchanged");
    for (const item of pending) describe(item, context);
    const unchanged = items.length - pending.length;
    if (check || !pending.length) {
        context.stdout.write(
            `${pending.length} differ, ${unchanged} unchanged\n`,
        );
        return check && pending.length ? 1 : 0;
    }

    const written = await writeItems(pending, tenantRoot, parsed, context);
    context.stdout.write(
        `${written.length} written, ${pending.length - written.length} skipped, ${unchanged} unchanged\n`,
    );

    reportWritten(written, context);
    return 0;
}
