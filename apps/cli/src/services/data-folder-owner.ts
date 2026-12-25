import { lstat, readdir, readFile } from "node:fs/promises";
import { join, relative } from "node:path";
import type { DoctorCheck } from "../types.js";
import { configDirectoryName } from "./compose-project.js";
import {
    needsUserSetup,
    readComposeValue,
    readImageTag,
} from "./compose-upgrade.js";
import { shellQuote } from "./shell-quote.js";

const name = "config folder owner";
const docs = "https://docs.eudiplo.dev/operate/docker-compose#non-root-user";
// Enough for a project folder; a larger tree is reported as not fully checked.
const maxEntries = 20_000;
const listed = 3;

/** The user Compose runs the backend as: EUDIPLO_USER, or 1000:1000. */
function backendUser(envContent: string, shellEnv: NodeJS.ProcessEnv): string {
    return (
        readComposeValue(envContent, "EUDIPLO_USER", shellEnv) ?? "1000:1000"
    );
}

/**
 * Files of root in the project's config folder, which the backend (running
 * as EUDIPLO_USER or the image's node user, never as root from 11.0) cannot
 * write. Releases before 11.0 created such files when they ran as root.
 */
export async function checkConfigFolderOwner(
    configPath: string,
    envPath: string | undefined,
    /** The environment Compose runs with. */
    shellEnv: NodeJS.ProcessEnv,
    platform: NodeJS.Platform = process.platform,
    /** The UID reported as root; tests set it to their own. */
    rootUid = 0,
): Promise<DoctorCheck> {
    if (platform === "win32") {
        return {
            name,
            status: "skip",
            message: "File owners are not checked on Windows.",
        };
    }
    try {
        await lstat(configPath);
    } catch {
        return {
            name,
            status: "skip",
            message: `${configPath} does not exist.`,
        };
    }
    const envContent = envPath
        ? await readFile(envPath, "utf8").catch(() => "")
        : "";
    const user = backendUser(envContent, shellEnv);
    const uid = user.split(":")[0];
    if (uid === "0") {
        return {
            name,
            status: "warn",
            message: `The backend runs as root (EUDIPLO_USER=${user}). Give ${configPath} to your user and set EUDIPLO_USER to it: ${docs}`,
        };
    }

    const { owned, complete } = await findRootOwned(configPath, rootUid);
    if (owned.length > 0) {
        return {
            name,
            status: "warn",
            message: describeRootOwned(configPath, owned, user),
        };
    }
    return {
        name,
        status: complete ? "pass" : "warn",
        message: complete
            ? `No files of root in ${configPath}; the backend runs as ${user}.`
            : `Checked the first ${maxEntries} entries of ${configPath}: none belongs to root.`,
    };
}

/**
 * The message `up` prints about files of root in the config folder: when they
 * stop the backend, it writes the cause only to its own log. Undefined when
 * there are none, or when the shell or the env file sets another mount, a
 * release before 11.0 or a backend that runs as root.
 */
export async function describeUnwritableConfig(
    configPath: string,
    envPath: string,
    /** The environment Compose runs with. */
    shellEnv: NodeJS.ProcessEnv,
    platform: NodeJS.Platform = process.platform,
    /** The UID reported as root; tests set it to their own. */
    rootUid = 0,
): Promise<string | undefined> {
    if (platform === "win32") {
        return undefined;
    }
    const envContent = await readFile(envPath, "utf8").catch(() => "");
    const user = backendUser(envContent, shellEnv);
    const image = readComposeValue(envContent, "EUDIPLO_IMAGE", shellEnv) ?? "";
    const mount = readComposeValue(
        envContent,
        "EUDIPLO_CONFIG_MOUNT",
        shellEnv,
    );
    if (
        mount !== `./${configDirectoryName}:/app/config` ||
        !needsUserSetup(readImageTag(image) ?? "latest") ||
        user.split(":")[0] === "0"
    ) {
        return undefined;
    }
    const { owned } = await findRootOwned(configPath, rootUid);
    return owned.length > 0
        ? describeRootOwned(configPath, owned, user)
        : undefined;
}

/**
 * Entries of `folder` (itself included) that belong to `rootUid`. Symbolic
 * links are not followed; the walk stops after a bounded number of entries.
 */
export async function findRootOwned(
    folder: string,
    rootUid = 0,
): Promise<{ owned: string[]; complete: boolean }> {
    const owned: string[] = [];
    let count = 0;
    const pending = [folder];
    while (pending.length > 0) {
        const path = pending.pop() as string;
        const entry = await lstat(path).catch(() => undefined);
        if (!entry) {
            continue;
        }
        count++;
        if (count > maxEntries) {
            return { owned, complete: false };
        }
        if (entry.uid === rootUid) {
            owned.push(path);
        }
        if (entry.isDirectory()) {
            const children = await readdir(path).catch(() => []);
            for (const child of children) {
                pending.push(join(path, child));
            }
        }
    }
    return { owned, complete: true };
}

/** The entries of root in `folder`, and the command that gives them to `user`. */
export function describeRootOwned(
    folder: string,
    owned: string[],
    user: string,
): string {
    const shown = owned
        .slice(0, listed)
        .map((path) => relative(folder, path) || ".")
        .join(", ");
    const more =
        owned.length > listed ? ` and ${owned.length - listed} more` : "";
    return `${owned.length} entries in ${folder} belong to root (${shown}${more}); the backend runs as ${user} and cannot write them. Run: sudo chown -R ${shellQuote(user)} ${shellQuote(folder)}`;
}
