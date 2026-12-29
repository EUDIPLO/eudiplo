import packageJson from "../../../package.json" with { type: "json" };
import type { CliInstallationMethod, CommandContext } from "../../types.js";

type SemverCore = [major: number, minor: number, patch: number];
type VersionComparison = "update-available" | "up-to-date" | "ahead";

type ReleaseLookup =
    | {
          status: VersionComparison;
          release: string;
          latestVersion: string;
          updateHint: string;
      }
    | { status: "unavailable"; reason: string };

export function versionText(): string {
    return `${packageJson.name} ${packageJson.version}`;
}

export async function versionStatus(
    context: CommandContext,
    format: "text" | "json",
): Promise<string> {
    const lookup = await lookUpRelease(context);
    return format === "json" ? renderJson(lookup) : renderText(lookup);
}

async function lookUpRelease(context: CommandContext): Promise<ReleaseLookup> {
    try {
        const source = updateSource(context);
        const release = await source.fetchLatest(context);
        const installed = parseSemver(packageJson.version);
        const latest = parseSemver(release);
        if (!installed) {
            throw new Error(
                `unrecognized installed version ${JSON.stringify(packageJson.version)}`,
            );
        }
        if (!latest) {
            throw new Error(`unrecognized version ${JSON.stringify(release)}`);
        }
        return {
            status: compareSemver(installed, latest),
            release,
            latestVersion: latest.join("."),
            updateHint: source.updateHint,
        };
    } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        return { status: "unavailable", reason };
    }
}

function renderText(lookup: ReleaseLookup): string {
    if (lookup.status === "unavailable") {
        return `${versionText()}\nlatest unavailable: ${lookup.reason}`;
    }
    const messages: Record<VersionComparison, string> = {
        "update-available": `update available: ${lookup.updateHint}`,
        "up-to-date": "up to date",
        ahead: "newer than the latest published version",
    };
    return [
        versionText(),
        `latest ${lookup.release}`,
        messages[lookup.status],
    ].join("\n");
}

// Exposes only the numeric version, never a remote pre-release label or the
// reason of a failed lookup.
function renderJson(lookup: ReleaseLookup): string {
    const report = {
        name: packageJson.name,
        currentVersion: packageJson.version,
        latestVersion:
            lookup.status === "unavailable" ? null : lookup.latestVersion,
        status: lookup.status,
    };
    return JSON.stringify(report, null, 2);
}

const GITHUB_LATEST_RELEASE =
    "https://api.github.com/repos/EUDIPLO/eudiplo/releases/latest";

/** Where each installation method looks up the latest version, and how it updates. */
const updateSources: Record<
    CliInstallationMethod,
    {
        fetchLatest: (context: CommandContext) => Promise<string>;
        updateHint: string;
    }
> = {
    npm: {
        fetchLatest: fetchLatestVersionForNpm,
        updateHint: "npm install -g @eudiplo/cli@latest",
    },
    npx: {
        fetchLatest: fetchLatestVersionForNpm,
        updateHint: "npx @eudiplo/cli@latest",
    },
    standalone: {
        fetchLatest: fetchLatestVersionForStandalone,
        updateHint: "curl -fsSL https://eudiplo.com/install.sh | bash",
    },
    "windows-archive": {
        fetchLatest: fetchLatestVersionForStandalone,
        updateHint:
            "download the Windows archive from https://github.com/EUDIPLO/eudiplo/releases/latest",
    },
};

function updateSource(context: CommandContext) {
    const source = updateSources[context.installationMethod];
    if (!source) {
        throw new Error(
            `unknown installation method ${JSON.stringify(context.installationMethod)}`,
        );
    }
    return source;
}

async function fetchLatestVersionForNpm(
    context: CommandContext,
): Promise<string> {
    const response = await context.fetch(
        `https://registry.npmjs.org/${encodeURIComponent(packageJson.name)}/latest`,
    );
    if (!response.ok) {
        throw new Error(`npm registry returned HTTP ${response.status}`);
    }

    const metadata = await response.json();
    if (!isPackageMetadata(metadata)) {
        throw new Error("npm registry response did not include a version");
    }
    return metadata.version;
}

async function fetchLatestVersionForStandalone(
    context: CommandContext,
): Promise<string> {
    const response = await context.fetch(GITHUB_LATEST_RELEASE, {
        headers: { Accept: "application/vnd.github+json" },
    });
    if (!response.ok) {
        throw new Error(`GitHub releases returned HTTP ${response.status}`);
    }

    const release = await response.json();
    if (!isReleaseMetadata(release)) {
        throw new Error("GitHub release response did not include a tag_name");
    }
    return release.tag_name.replace(/^v/, "");
}

function isPackageMetadata(value: unknown): value is { version: string } {
    return (
        typeof value === "object" &&
        value !== null &&
        "version" in value &&
        typeof value.version === "string"
    );
}

function isReleaseMetadata(value: unknown): value is { tag_name: string } {
    return (
        typeof value === "object" &&
        value !== null &&
        "tag_name" in value &&
        typeof value.tag_name === "string"
    );
}

function compareSemver(
    installed: SemverCore,
    latest: SemverCore,
): VersionComparison {
    for (const [index, part] of installed.entries()) {
        if (part > latest[index]) {
            return "ahead";
        }
        if (part < latest[index]) {
            return "update-available";
        }
    }
    return "up-to-date";
}

/** Reads `major.minor.patch` and ignores a pre-release suffix. */
function parseSemver(version: string): SemverCore | null {
    const match =
        /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?$/.exec(
            version,
        );
    if (!match) return null;
    const core: SemverCore = [
        Number(match[1]),
        Number(match[2]),
        Number(match[3]),
    ];
    return core.every(Number.isSafeInteger) ? core : null;
}
