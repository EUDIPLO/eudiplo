import { readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { readStringFlag } from "../../options.js";
import {
    buildComposePullArgs,
    buildComposeUpArgs,
} from "../../services/compose-args.js";
import {
    configDirectoryName,
    defaultComposeFileName,
} from "../../services/compose-project.js";
import {
    managedServices,
    migrationNotes,
    needsUserSetup,
    planImageUpgrade,
} from "../../services/compose-upgrade.js";
import { planUserSetup } from "../../services/compose-user-setup.js";
import {
    assertWritable,
    runCompose,
    unsupportedCommand,
} from "../../services/deployment-drivers.js";
import { resolveInstance } from "../../services/instance-selection.js";
import type {
    CliConfig,
    CommandContext,
    DriverCommandOptions,
    ParsedArgs,
} from "../../types.js";
import { createPrompter } from "../shared.js";

export async function runUpgradeCommand(
    config: CliConfig,
    parsed: ParsedArgs,
    context: CommandContext,
): Promise<number> {
    const [instanceName, instance] = resolveInstance(config, parsed);
    if (instance.target !== "compose") {
        throw new Error(unsupportedCommand("upgrade", instance.target));
    }
    const options: DriverCommandOptions = {
        instanceName,
        instance,
        args: [],
        flags: parsed.flags,
        context,
    };
    assertWritable(options);

    const tag = readStringFlag(parsed.flags, "image-tag");
    if (!tag) {
        throw new Error("upgrade requires --image-tag <tag>.");
    }
    if (!instance.envFile) {
        throw new Error(
            `Instance ${instanceName} has no env file, so its images are not managed by the CLI.`,
        );
    }
    const envPath = resolve(
        instance.projectDirectory ?? context.cwd,
        instance.envFile,
    );
    const original = await readEnvFile(envPath);
    const plan = planImageUpgrade(original, tag);
    const projectDirectory = instance.projectDirectory ?? context.cwd;
    const userSetup = needsUserSetup(tag)
        ? await planUserSetup(
              plan.content,
              projectDirectory,
              instance.composeFiles?.[0] ??
                  instance.composeFile ??
                  defaultComposeFileName,
          )
        : undefined;
    const envContent = userSetup?.envContent ?? plan.content;
    if (userSetup?.rootOwned) {
        context.stderr.write(
            `./${configDirectoryName} in ${projectDirectory} belongs to root, so the backend of ${tag}, which does not run as root, cannot write it. Give it to your user first, then run this upgrade again: sudo chown -R "$(id -u):$(id -g)" ${join(projectDirectory, configDirectoryName)} (https://docs.eudiplo.dev/operate/docker-compose#non-root-user). Nothing was changed.\n`,
        );
        return 1;
    }

    if (
        plan.changes.length === 0 &&
        !userSetup?.envContent &&
        !userSetup?.compose &&
        !userSetup?.edited &&
        !userSetup?.rootOwned
    ) {
        context.stdout.write(
            `${instanceName} already uses image tag ${tag}.\n`,
        );
        return 0;
    }

    context.stdout.write(`Upgrade ${instanceName}:\n`);
    for (const change of plan.changes) {
        context.stdout.write(
            change.movedFrom
                ? `  ${change.movedFrom}:${change.from} -> ${change.repository}:${change.to}\n`
                : `  ${change.repository}: ${change.from} -> ${change.to}\n`,
        );
    }
    if (userSetup?.envContent) {
        context.stdout.write(
            `  ${envPath}: EUDIPLO_USER=${userSetup.user}, the owner of ./${configDirectoryName}\n`,
        );
    }
    if (userSetup?.compose) {
        context.stdout.write(
            `  ${userSetup.compose.path}: replaced with the current template, which runs the backend as EUDIPLO_USER; the previous file is kept as ${userSetup.compose.backupPath}\n`,
        );
    }
    const notes = new Set(
        plan.changes.flatMap((change) =>
            migrationNotes(change.from, change.to),
        ),
    );
    if (userSetup?.rootFiles) {
        notes.add(userSetup.rootFiles);
    }
    if (userSetup?.edited) {
        notes.add(
            `${userSetup.edited.path} was changed after eudiplo init, so it is not replaced. Add the user: line, the nocopy uploads mount, the eudiplo-uploads-owner service and the depends_on entry for it from ${userSetup.edited.templatePath}, which this upgrade writes, then run eudiplo up.`,
        );
    }
    for (const note of notes) {
        context.stdout.write(`Note: ${note}\n`);
    }

    if (!(await confirmUpgrade(parsed, context))) {
        context.stdout.write("Upgrade cancelled. Nothing was changed.\n");
        return 0;
    }

    // Writing to the existing path keeps its owner-only permissions.
    await writeFile(envPath, envContent, "utf8");
    if (userSetup?.edited) {
        await writeFile(
            userSetup.edited.templatePath,
            userSetup.edited.content,
            "utf8",
        );
    }
    if (userSetup?.compose) {
        await writeFile(
            userSetup.compose.backupPath,
            userSetup.compose.original,
            "utf8",
        );
        await writeFile(
            userSetup.compose.path,
            userSetup.compose.content,
            "utf8",
        );
    }
    const restore = async () => {
        await writeFile(envPath, original, "utf8");
        if (userSetup?.compose) {
            await writeFile(
                userSetup.compose.path,
                userSetup.compose.original,
                "utf8",
            );
        }
        if (userSetup?.edited) {
            await rm(userSetup.edited.templatePath, { force: true });
        }
    };

    // Pull only the images this upgrade changes. The other services keep
    // their images, and a registry that stopped serving one of them (MinIO's
    // images now need a login) must not block the upgrade.
    const pulled = await runCompose(
        buildComposePullArgs(
            plan.changes.map((change) => managedServices[change.key]),
        ),
        options,
    );
    if (pulled !== 0) {
        await restore();
        context.stderr.write(
            `Pulling the new images failed. Restored the previous image tags in ${envPath}${userSetup?.compose ? ` and the previous ${userSetup.compose.path}` : ""}.\n`,
        );
        return pulled;
    }

    // The backend of 11.0 cannot start on files it cannot write, nor with a
    // Compose file that does not run it as EUDIPLO_USER yet.
    if (userSetup?.rootFiles || userSetup?.edited) {
        context.stdout.write(
            `Pulled ${tag}. The services were not recreated: fix the notes above, then run eudiplo up.\n`,
        );
        return 0;
    }

    const recreated = await runCompose(buildComposeUpArgs(), options);
    if (recreated !== 0) {
        context.stderr.write(
            `The new images were pulled and ${envPath} now uses ${tag}${userSetup?.compose ? `, and ${userSetup.compose.path} is the current template (the previous file is ${userSetup.compose.backupPath})` : ""}, but recreating the services failed. Fix the error above and run eudiplo up.\n`,
        );
        return recreated;
    }

    context.stdout.write(`Upgraded ${instanceName} to ${tag}.\n`);
    return 0;
}

async function readEnvFile(path: string): Promise<string> {
    try {
        return await readFile(path, "utf8");
    } catch (error) {
        if (
            error instanceof Error &&
            "code" in error &&
            error.code === "ENOENT"
        ) {
            throw new Error(`Env file not found: ${path}`);
        }
        throw error;
    }
}

async function confirmUpgrade(
    parsed: ParsedArgs,
    context: CommandContext,
): Promise<boolean> {
    if (parsed.flags.yes === true) {
        return true;
    }
    if (context.interactive !== true) {
        throw new Error("upgrade requires --yes in non-interactive mode.");
    }
    const prompter = createPrompter(context);
    try {
        const answer = (await prompter.ask("Continue? [y/N]: "))
            .trim()
            .toLowerCase();
        return answer === "y" || answer === "yes";
    } finally {
        prompter.close();
    }
}
