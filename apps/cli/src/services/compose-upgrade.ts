import { createHash } from "node:crypto";

/**
 * Application upgrades for Compose instances.
 *
 * The CLI manages exactly two lines in the instance env file:
 * EUDIPLO_IMAGE and EUDIPLO_CLIENT_IMAGE, pointing at the official images.
 * An upgrade rewrites the tag on those lines and nothing else: every other
 * byte of the file, including comments, ordering, user keys and line
 * endings, is kept as it was.
 */

const managedImages = {
    EUDIPLO_IMAGE: "ghcr.io/eudiplo/eudiplo",
    EUDIPLO_CLIENT_IMAGE: "ghcr.io/eudiplo/eudiplo-client",
} as const;

type ManagedKey = keyof typeof managedImages;

/** The Compose service that runs the image of each managed line. */
export const managedServices: Record<ManagedKey, string> = {
    EUDIPLO_IMAGE: "eudiplo",
    EUDIPLO_CLIENT_IMAGE: "eudiplo-client",
};

// Releases up to v8.1.0 were published while the project was hosted by the
// OpenWallet Foundation. Instances still on those images are moved to the
// current repository by their next upgrade.
const legacyImages: Record<ManagedKey, string> = {
    EUDIPLO_IMAGE: "ghcr.io/openwallet-foundation/eudiplo",
    EUDIPLO_CLIENT_IMAGE: "ghcr.io/openwallet-foundation/eudiplo-client",
};

interface ImageChange {
    key: ManagedKey;
    repository: string;
    /** The legacy repository the line pointed at, when it is being moved. */
    movedFrom?: string;
    from: string;
    to: string;
}

interface UpgradePlan {
    changes: ImageChange[];
    /** The env file with only the managed tags replaced. */
    content: string;
}

// OCI tag grammar: up to 128 characters, no leading "." or "-".
const TAG = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/;

export function assertImageTag(tag: string): void {
    if (!TAG.test(tag)) {
        throw new Error(
            `Invalid image tag ${JSON.stringify(tag)}. Tags contain letters, digits, "_", "." and "-", and cannot start with "." or "-".`,
        );
    }
}

/** Returns the tag of `value` if it is `repository:<tag>`. */
function tagOf(value: string, repository: string): string | undefined {
    const prefix = `${repository}:`;
    if (!value.startsWith(prefix)) {
        return undefined;
    }
    const tag = value.slice(prefix.length);
    return TAG.test(tag) ? tag : undefined;
}

/**
 * Plans a tag change for the managed image lines. Lines on a legacy
 * repository are moved to the current one. Refuses rather than guesses when
 * a line has been customised (another registry, a digest, or no tag),
 * because that line is then user-managed.
 */
export function planImageUpgrade(content: string, tag: string): UpgradePlan {
    assertImageTag(tag);

    const found = new Set<ManagedKey>();
    const changes: ImageChange[] = [];
    // Split on "\n" only, so "\r" stays attached to its line and CRLF files
    // are written back with CRLF.
    const lines = content.split("\n").map((line) => {
        const match = /^(EUDIPLO_IMAGE|EUDIPLO_CLIENT_IMAGE)=(.*?)(\r?)$/.exec(
            line,
        );
        if (!match) {
            return line;
        }
        const key = match[1] as ManagedKey;
        const value = match[2];
        const lineEnding = match[3];
        const repository = managedImages[key];

        if (found.has(key)) {
            throw new Error(
                `${key} is defined more than once in the env file.`,
            );
        }
        found.add(key);

        const currentTag = tagOf(value, repository);
        const legacyTag = tagOf(value, legacyImages[key]);
        const current = currentTag ?? legacyTag;
        if (current === undefined) {
            throw new Error(
                `${key} is set to ${value}, which is not a CLI-managed image. Update it yourself, or restore ${repository}:<tag> to let the CLI manage it.`,
            );
        }

        if (currentTag === undefined) {
            changes.push({
                key,
                repository,
                movedFrom: legacyImages[key],
                from: current,
                to: tag,
            });
        } else if (current !== tag) {
            changes.push({ key, repository, from: current, to: tag });
        }
        return `${key}=${repository}:${tag}${lineEnding}`;
    });

    if (!found.has("EUDIPLO_IMAGE")) {
        throw new Error(
            "The env file does not define EUDIPLO_IMAGE, so there is no CLI-managed image to upgrade.",
        );
    }

    return { changes, content: lines.join("\n") };
}

interface Version {
    major: number;
    minor: number;
    patch: number;
}

function parseVersion(tag: string): Version | undefined {
    const match = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(tag);
    if (!match) {
        return undefined;
    }
    return {
        major: Number(match[1]),
        minor: Number(match[2]),
        patch: Number(match[3]),
    };
}

function compareVersions(a: Version, b: Version): number {
    return a.major - b.major || a.minor - b.minor || a.patch - b.patch;
}

const migrationBaseUrl = "https://docs.eudiplo.dev/upgrade";

/**
 * Notes to show before an upgrade: the migration guide for every major
 * version crossed, a downgrade warning, or a pointer to the guide index when
 * the tags are not plain versions (e.g. "latest").
 */
export function migrationNotes(from: string, to: string): string[] {
    const fromVersion = parseVersion(from);
    const toVersion = parseVersion(to);

    if (!fromVersion || !toVersion) {
        return [
            `Cannot compare ${from} and ${to} as versions. Check the release notes and ${migrationBaseUrl} before continuing.`,
        ];
    }

    const order = compareVersions(fromVersion, toVersion);
    if (order > 0) {
        return [
            `${to} is older than ${from}. Downgrades are not supported once database migrations have run; restore a backup instead if you need to go back.`,
        ];
    }

    const notes: string[] = [];
    for (let major = fromVersion.major + 1; major <= toVersion.major; major++) {
        notes.push(
            `Major version ${major}: read ${migrationBaseUrl}/${major - 1}.x-to-${major}.0 first.`,
        );
    }
    return notes;
}

/**
 * From 11.0 the backend image runs as node (1000:1000) and no longer changes
 * the owner of its data folders at startup. A Compose project therefore names
 * the user that owns its config folder in EUDIPLO_USER, and its Compose file
 * runs the backend as that user.
 */
const userSetupMajor = 11;

/** Whether an upgrade to `to` needs EUDIPLO_USER and a Compose file using it. */
export function needsUserSetup(to: string): boolean {
    // A tag that starts with a major version (10, 10.3, v11.0.0-rc.1) is
    // judged by it; others (latest, main) follow the newest release.
    const major = /^v?(\d+)(?:[.-]|$)/.exec(to);
    return major === null || Number(major[1]) >= userSetupMajor;
}

/**
 * SHA-256 of every Compose template that `eudiplo init` wrote before the
 * template ran the backend as EUDIPLO_USER (apps/cli/templates/docker-compose.yml
 * in the history of main). Only such an unedited file is replaced by an
 * upgrade; a file the operator changed is left as it is.
 */
const earlierComposeTemplates = new Set([
    "0db8d1d4cac7e8976db0dd8d5513621b028d5498ba14b766df96abd79b965e46",
    "15ea67bb8c0f7357559b399e257fed3f6517a24d1b255fd3c65e0aae5f550ddd",
    "2dd5762de45b18e06a662e8af4d8dc3546f808631425779cc6383a7eba6dcd8b",
    "563cbb95d9fca0244874eace5864699e4ff4154f22048a2b659b1ff84da75351",
    "6175e826f7b5ff6438a48f9ae181b9d068a91d4ab2db64048551e02e508727db",
    "66b4cd2acdc8da56d7cf6aaef9b201892283735dcca28a83fa9eacb068594ecc",
    "92e9bfb91b55b81c667a2fad6d247bb26aba1653687df9234e2e1d20851051fc",
    "954f7c7e12efca26b58087f96bfbcd57799bb1a8e42493daf995c6f693dcbcdf",
    "a4745264ad3b21079903e461b6d6573d477a9b975131276fc8118c1da82e94da",
    "a8bd95abec0ea6c3f504eefd818c34c2716e9105f36cfc1305d7f85bebf5b492",
    "b9758ec88be8ab47d5d6f733975d62d75407745ff3ac90434d06ad795f0c5620",
    "c235a42b00d0729f738dc719f9c1e908485097f4ae6bce7aaebab89614ad0a84",
    "d153c21ed2ebc69d305b51740a834c69fe1f57feb86350fe8b237905e27a9ff1",
    "d54ba89719d94471b100aa34575577b69625caa769db0857fe699a145642794b",
    "df4225fcaac4dc4f5984183c2df4603008bbb18f523314a5a55c8b53209365ac",
    "f91a30702a627236bf58d0431822e4479a597c5e9b7de655df7089891d331228",
]);

/** Whether a Compose file is an unedited template of an earlier CLI. */
export function isEarlierComposeTemplate(content: string): boolean {
    return earlierComposeTemplates.has(
        createHash("sha256").update(content).digest("hex"),
    );
}

/** Whether a Compose file runs the backend as EUDIPLO_USER. */
export function composeFileUsesUser(content: string): boolean {
    return /\$\{EUDIPLO_USER\b/.test(content);
}

/**
 * The value of EUDIPLO_USER in an env file, or undefined when the file does
 * not set it or sets it empty (Compose then uses its default, 1000:1000).
 */
export function readComposeUser(envContent: string): string | undefined {
    return readComposeValue(envContent, "EUDIPLO_USER");
}

/**
 * The value Compose uses for `key`: a variable of the shell, even an empty
 * one, takes precedence over the env file. Undefined when unset or empty.
 */
export function readComposeValue(
    envContent: string,
    key: "EUDIPLO_USER" | "EUDIPLO_IMAGE" | "EUDIPLO_CONFIG_MOUNT",
    shellEnv: NodeJS.ProcessEnv = {},
): string | undefined {
    const match = new RegExp(String.raw`^${key}=([^\r\n]*)\r?$`, "m").exec(
        envContent,
    );
    const value =
        shellEnv[key] ?? match?.[1].trim().replace(/^(['"])(.*)\1$/, "$2");
    return value || undefined;
}

/** The tag of an image reference, without its digest, or undefined. */
export function readImageTag(image: string): string | undefined {
    return /:([^:/]+)$/.exec(image.split("@")[0])?.[1];
}

/** Whether an env file has an EUDIPLO_USER line, empty or not. */
export function envSetsComposeUser(envContent: string): boolean {
    return /^EUDIPLO_USER=/m.test(envContent);
}

/**
 * Adds `EUDIPLO_USER=<user>` to an env file that does not set it, after the
 * EUDIPLO_CONFIG_MOUNT line or at the end. Every other byte is kept. Returns
 * undefined when nothing needs to change.
 */
export function addComposeUser(
    content: string,
    user: string | undefined,
): string | undefined {
    // A line without a value counts as set: a second line would conflict.
    if (!user || envSetsComposeUser(content)) {
        return undefined;
    }
    const lineEnding = content.includes("\r\n") ? "\r\n" : "\n";
    const line = `EUDIPLO_USER=${user}`;
    const lines = content.split("\n");
    const mount = lines.findIndex((entry) =>
        entry.startsWith("EUDIPLO_CONFIG_MOUNT="),
    );
    if (mount >= 0) {
        lines.splice(mount + 1, 0, `${line}${lineEnding.slice(0, -1)}`);
        return lines.join("\n");
    }
    const separator =
        content.length === 0 || content.endsWith("\n") ? "" : lineEnding;
    return `${content}${separator}${line}${lineEnding}`;
}
