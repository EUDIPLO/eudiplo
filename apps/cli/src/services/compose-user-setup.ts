import { readFile, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
    composeUser,
    configDirectoryName,
    createComposeFile,
} from "./compose-project.js";
import {
    addComposeUser,
    composeFileUsesUser,
    envSetsComposeUser,
    isEarlierComposeTemplate,
    readComposeUser,
} from "./compose-upgrade.js";
import { describeRootOwned, findRootOwned } from "./data-folder-owner.js";

export interface UserSetup {
    /** The owner of the config folder, or undefined (Windows, no folder, root). */
    user?: string;
    /** The config folder belongs to root, so no EUDIPLO_USER is written. */
    rootOwned?: boolean;
    /** Files of root in the config folder, and the command that fixes them. */
    rootFiles?: string;
    /** An edited Compose file without EUDIPLO_USER, left as it is. */
    edited?: { path: string; templatePath: string; content: string };
    /** The env file with EUDIPLO_USER added, when it did not set it. */
    envContent?: string;
    /** A Compose file that does not use EUDIPLO_USER yet. */
    compose?: {
        path: string;
        backupPath: string;
        original: string;
        content: string;
    };
}

/**
 * From 11.0 the image no longer gives its data folders to the backend's user,
 * so the project names that user (EUDIPLO_USER, the owner of ./config) and its
 * Compose file must run the backend as it. An unedited Compose file of an
 * earlier CLI is replaced with the current template, and a backup keeps it;
 * an edited one is left as it is and the template is written next to it.
 */
export async function planUserSetup(
    envContent: string,
    projectDirectory: string,
    composeFile: string,
    platform: NodeJS.Platform = process.platform,
    /** The UID treated as root; tests set it to their own. */
    rootUid = 0,
): Promise<UserSetup> {
    const configPath = join(projectDirectory, configDirectoryName);
    const user = await composeUser(configPath, platform, rootUid);
    const setup: UserSetup = {
        user,
        rootOwned:
            user === undefined &&
            !envSetsComposeUser(envContent) &&
            (await stat(configPath).then(
                (entry) => entry.uid === rootUid,
                () => false,
            )),
        envContent: addComposeUser(envContent, user),
    };
    // Releases up to 10.1 ran the backend as root, so files it wrote into a
    // folder of the user belong to root and the 11.0 backend cannot write them.
    if (!setup.rootOwned && platform !== "win32") {
        const { owned } = await findRootOwned(configPath, rootUid);
        if (owned.length > 0) {
            setup.rootFiles = describeRootOwned(
                configPath,
                owned,
                readComposeUser(envContent) ?? user ?? "1000:1000",
            );
        }
    }
    const path = resolve(projectDirectory, composeFile);
    let original: string;
    try {
        original = await readFile(path, "utf8");
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") {
            return setup;
        }
        throw error;
    }
    if (composeFileUsesUser(original)) {
        return setup;
    }
    const content = await createComposeFile();
    if (isEarlierComposeTemplate(original)) {
        setup.compose = { path, backupPath: `${path}.bak`, original, content };
    } else {
        setup.edited = { path, templatePath: `${path}.new`, content };
    }
    return setup;
}
