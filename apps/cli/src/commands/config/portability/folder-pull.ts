import { createHash } from "node:crypto";
import { lstat, readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import type { ConfigBundle } from "@eudiplo/config-format/config-bundle.js";
import {
    acceptsBareConfigFile,
    type ConfigFile,
    type ConfigResourceKind,
    isConfigDocument,
    normalizeDocument,
    resourceId,
} from "@eudiplo/config-format/config-format.js";
import {
    type ConfigChange,
    configChanges,
    readConfigFileValues,
    resolveConfigVariables,
    stableConfigJson,
} from "@eudiplo/config-format/config-values.js";
import { secretFieldValues } from "@eudiplo/config-format/secret-fields.js";
import { TENANT_FOLDER_IMAGES } from "@eudiplo/config-format/tenant-folder.js";
import { printable } from "../../shared.js";
import { readSecretFieldPlaceholders } from "../secret-fields.js";
import { folderResources, resourceFiles } from "./folder-bundle.js";
import {
    folderPaths,
    requirementValue,
    serializeForFolder,
} from "./folder-export.js";
import { wrapBare } from "./upgrade.js";

type Json = Record<string, any>;

/** Ownership of one resource, as `GET /api/config-bundles/resources` lists it. */
export interface ResourceOwnership {
    kind: string;
    resourceId: string;
    ownership: string;
}

export interface PullSelection {
    /** Every resource of the export, not only the detached ones. */
    all: boolean;
    /** Resources named as `<Kind>/<id>`; images are left out then. */
    resources: string[];
}

export interface PullItem {
    /** `<Kind>/<id>`, or undefined for an image. */
    resource?: string;
    /** Path in the tenant folder, with `/` separators. */
    file: string;
    state: "new" | "changed" | "unchanged";
    /** Field changes of a changed document, secret values redacted. */
    changes: ConfigChange[];
    /** Pointers whose local value stays, because the export holds no value. */
    kept: string[];
    /** Local placeholders the instance's value replaces. */
    replaced: { path: string; placeholder: string }[];
    /** Values the written file still needs, as the export names them. */
    required: { path: string; value: string; code: string }[];
    detached: boolean;
    /** What to write; absent for an unchanged file. */
    contents?: string | Buffer;
}

export interface PullPlan {
    items: PullItem[];
    /** Local files that could not be compared, and resources left out. */
    warnings: string[];
}

interface LocalDocument {
    file: string;
    document: Json;
    /** A file without the document envelope (a `kms.json`), wrapped. */
    bare: boolean;
}

const sha256 = (value: Buffer): string =>
    createHash("sha256").update(value).digest("hex");

const keyOf = (kind: string, id: string) => `${kind}/${id}`;

const segments = (pointer: string): string[] =>
    pointer
        .split("/")
        .slice(1)
        .map((part) => part.replaceAll("~1", "/").replaceAll("~0", "~"));

function valueAt(root: unknown, pointer: string): unknown {
    let current = root as any;
    for (const key of segments(pointer)) {
        if (
            current === null ||
            typeof current !== "object" ||
            !Object.hasOwn(current, key)
        )
            return undefined;
        current = current[key];
    }
    return current;
}

/** Sets the value at `pointer` when its parent exists; says whether it did. */
function setAt(root: unknown, pointer: string, value: unknown): boolean {
    const keys = segments(pointer);
    const last = keys.pop();
    if (last === undefined || last === "__proto__") return false;
    let current = root as any;
    for (const key of keys) {
        if (
            current === null ||
            typeof current !== "object" ||
            !Object.hasOwn(current, key)
        )
            return false;
        current = current[key];
    }
    if (current === null || typeof current !== "object") return false;
    current[last] = value;
    return true;
}

function* stringLeaves(
    value: unknown,
    path: string,
): Generator<[string, string]> {
    if (typeof value === "string") yield [path, value];
    else if (Array.isArray(value))
        for (const [index, item] of value.entries())
            yield* stringLeaves(item, `${path}/${index}`);
    else if (value && typeof value === "object")
        for (const [key, item] of Object.entries(value))
            yield* stringLeaves(
                item,
                `${path}/${key.replaceAll("~", "~0").replaceAll("/", "~1")}`,
            );
}

const within = (path: string, parents: string[]): boolean =>
    parents.some((parent) => path === parent || path.startsWith(`${parent}/`));

/**
 * The documents of a tenant folder by `<Kind>/<id>`. A file is found by the
 * ID in its spec, not by its name, as the startup import reads it. A file
 * that cannot be read as a document of its kind is reported and its path is
 * remembered, so that no pulled resource is written over it.
 */
async function localDocuments(tenantRoot: string): Promise<{
    documents: Map<string, LocalDocument>;
    /** Every file of the folder's layout, in lower case. */
    taken: Set<string>;
    /** Why a file was not read, by its path in lower case. */
    unread: Map<string, { file: string; reason: string }>;
}> {
    const documents = new Map<string, LocalDocument>();
    const taken = new Set<string>();
    const unread = new Map<string, { file: string; reason: string }>();
    for (const resource of folderResources()) {
        for (const file of await resourceFiles(tenantRoot, resource)) {
            taken.add(file.toLowerCase());
            try {
                const parsed = JSON.parse(
                    await readFile(join(tenantRoot, file), "utf8"),
                );
                const document: ConfigFile | undefined = isConfigDocument(
                    parsed,
                )
                    ? parsed
                    : acceptsBareConfigFile(resource.kind)
                      ? (wrapBare(resource.kind, parsed, file) as ConfigFile)
                      : undefined;
                if (!document)
                    throw new Error(
                        "no document envelope; run eudiplo config upgrade first",
                    );
                const { kind } = normalizeDocument(document);
                if (kind !== resource.kind)
                    throw new Error(
                        `contains ${kind}, expected ${resource.kind}`,
                    );
                const key = keyOf(kind, resourceId(document));
                if (documents.has(key))
                    throw new Error(
                        `${key} is also in ${documents.get(key)!.file}`,
                    );
                documents.set(key, {
                    file,
                    document,
                    bare: !isConfigDocument(parsed),
                });
            } catch (error) {
                unread.set(file.toLowerCase(), {
                    file,
                    reason:
                        error instanceof SyntaxError
                            ? "invalid JSON"
                            : (error as Error).message,
                });
            }
        }
    }
    return { documents, taken, unread };
}

/**
 * The document to write for a resource that has a local file: what the
 * instance exported, with the parts only the file knows kept.
 *
 * - A value the export cannot hold (a client secret, a private key; the
 *   manifest lists them as requirements) keeps its local value.
 * - A value whose `${VAR}` placeholder, filled from `env`, gives what the
 *   instance holds keeps the placeholder. One that gives something else, or
 *   cannot be filled, is replaced by the instance's value and reported.
 * - `metadata` stays the file's; its generation is raised to the stored one,
 *   so that a later startup import does not skip the file as stale.
 */
function mergeDocument(
    kind: ConfigResourceKind,
    exported: Json,
    local: Json,
    requirementPaths: string[],
    env: Record<string, string | undefined>,
    tenantId: string,
): Pick<PullItem, "kept" | "replaced"> & { document: Json } {
    const metadata: Json = { ...(local.metadata ?? {}) };
    const generation = exported.metadata?.generation ?? 1;
    if (generation > (metadata.generation ?? 1))
        metadata.generation = generation;
    const document: Json = {
        $schema: exported.$schema,
        // A file without metadata gets none, unless the generation is raised.
        ...(local.metadata !== undefined || Object.keys(metadata).length
            ? { metadata }
            : {}),
        spec: structuredClone(exported.spec),
    };

    const kept: string[] = [];
    for (const path of requirementPaths) {
        const value = valueAt(local, path);
        if (value !== undefined && setAt(document, path, value))
            kept.push(path);
    }

    // A kms.json has no escaped form.
    const escaped = kind !== "KmsConfig";
    // The file as the instance was given it: a whole ${NAME} in a secret
    // field is the reference ${env:NAME}, other placeholders are filled in.
    const read = readSecretFieldPlaceholders(kind, local, {
        type: "tenant",
        tenantId,
    }).payload as Json;
    const filled = resolveConfigVariables(read, env, escaped ? "keep" : "none")
        .value as Json;
    for (const [path, raw] of stringLeaves(local.spec, "/spec")) {
        const value = valueAt(filled, path);
        if (value === raw || within(path, kept)) continue;
        if (valueAt(document, path) === value) setAt(document, path, raw);
    }

    // Every placeholder of the file, filled in or not, that did not survive.
    const replaced: PullItem["replaced"] = [];
    const seen = new Set<string>();
    for (const { path, placeholder } of readConfigFileValues(
        read.spec,
        escaped ? "resolve" : "none",
    ).placeholders) {
        const pointer = `/spec${path}`;
        if (seen.has(pointer) || within(pointer, kept)) continue;
        seen.add(pointer);
        if (
            stableConfigJson(valueAt(document, pointer)) !==
            stableConfigJson(valueAt(local, pointer))
        )
            replaced.push({ path: pointer, placeholder });
    }
    return { document, kept, replaced };
}

function selected(
    bundle: ConfigBundle,
    ownership: ResourceOwnership[],
    selection: PullSelection,
    warnings: string[],
): Set<string> {
    const exported = new Set(
        bundle.documents.map((document) =>
            keyOf(normalizeDocument(document).kind, resourceId(document)),
        ),
    );
    if (selection.resources.length) {
        const unknown = selection.resources.filter((key) => !exported.has(key));
        if (unknown.length)
            throw new Error(
                `Not part of the export of tenant ${printable(bundle.manifest.tenant)}: ${unknown.join(", ")}. Name resources as <Kind>/<id>, for example PresentationConfig/age-check.`,
            );
        return new Set(selection.resources);
    }
    if (selection.all) return exported;
    const detached = new Set<string>();
    for (const entry of ownership) {
        if (entry.ownership !== "detached") continue;
        const key = keyOf(entry.kind, entry.resourceId);
        if (exported.has(key)) detached.add(key);
        else warnings.push(`${key}: detached, but not part of the export`);
    }
    return detached;
}

/**
 * Compares an export with a tenant folder and says what a pull would write.
 * Nothing is written and no local file is ever removed: a resource deleted on
 * the instance keeps its file.
 *
 * @param env what `${VAR}` placeholders of the folder are filled from to
 * compare them; pass a `folderEnvironment`, not the process environment
 */
export async function planPull(
    bundle: ConfigBundle,
    ownership: ResourceOwnership[],
    tenantRoot: string,
    selection: PullSelection,
    env: Record<string, string | undefined>,
): Promise<PullPlan> {
    const local = await localDocuments(tenantRoot);
    const warnings = [...local.unread.values()].map(
        ({ file, reason }) => `${file}: not compared: ${reason}`,
    );
    const scope = { type: "tenant" as const, tenantId: basename(tenantRoot) };
    const wanted = selected(bundle, ownership, selection, warnings);
    const detached = new Set(
        ownership
            .filter((entry) => entry.ownership === "detached")
            .map((entry) => keyOf(entry.kind, entry.resourceId)),
    );
    const paths = folderPaths(bundle);
    const items: PullItem[] = [];

    for (const exported of bundle.documents as Json[]) {
        const { kind } = normalizeDocument(exported);
        const id = resourceId(exported as any);
        const key = keyOf(kind, id);
        if (!wanted.has(key)) continue;
        const requirements = bundle.manifest.requirements.filter(
            (requirement) =>
                requirement.resource.kind === kind &&
                requirement.resource.id === id,
        );
        const existing = local.documents.get(key);
        const file = existing?.file ?? paths.get(key)!;
        if (!existing && local.taken.has(file.toLowerCase())) {
            // The warnings are printed after the plan, which this ends.
            const reason = local.unread.get(file.toLowerCase())?.reason;
            throw new Error(
                `${file} exists, but does not hold ${printable(key)}${reason ? ` (${reason})` : ""}. Fix or move the file, then pull again.`,
            );
        }
        // Whatever else is at the path of a new file, such as a symbolic
        // link, which the folder's files do not include, is not replaced.
        if (
            !existing &&
            (await lstat(join(tenantRoot, ...file.split("/"))).catch(
                () => undefined,
            ))
        )
            throw new Error(
                `${file} exists, but is not a file that holds ${printable(key)}. Fix or move it, then pull again.`,
            );
        const merged = existing
            ? mergeDocument(
                  kind,
                  exported,
                  existing.document,
                  requirements.map((requirement) => requirement.path),
                  env,
                  scope.tenantId,
              )
            : { document: exported, kept: [], replaced: [] };
        // The secret fields of both sides, so that no value of one is shown
        // even where the export lists no requirement for it.
        // A bare file has no version of its own: one that differs only in
        // the version it was wrapped with stays as it is.
        const compared =
            existing?.bare === true
                ? { ...merged.document, $schema: existing.document.$schema }
                : merged.document;
        const changes = existing
            ? configChanges(
                  existing.document,
                  compared,
                  [existing.document.spec, merged.document.spec].flatMap(
                      (spec) =>
                          secretFieldValues(kind, spec, scope).map((field) =>
                              field.at.join("."),
                          ),
                  ),
              )
            : [];
        const state = !existing
            ? "new"
            : stableConfigJson(existing.document) === stableConfigJson(compared)
              ? "unchanged"
              : "changed";
        items.push({
            resource: key,
            file,
            state,
            changes,
            kept: merged.kept,
            replaced: merged.replaced,
            required: requirements
                .filter(
                    (requirement) => !merged.kept.includes(requirement.path),
                )
                .map((requirement) => ({
                    path: requirement.path,
                    code: requirement.code,
                    value: requirementValue(requirement),
                })),
            detached: detached.has(key),
            ...(state === "unchanged"
                ? {}
                : { contents: serializeForFolder(merged.document) }),
        });
    }

    // Images belong to no resource, so a pull of named resources leaves them.
    if (!selection.resources.length)
        for (const asset of bundle.assets) {
            if (!asset.path.startsWith(`${TENANT_FOLDER_IMAGES}/`))
                throw new Error(
                    `Unexpected asset path in export: ${printable(asset.path)}`,
                );
            const data = Buffer.from(asset.data, "base64");
            const current = await readFile(
                join(tenantRoot, ...asset.path.split("/")),
            ).catch((error: NodeJS.ErrnoException) => {
                if (error.code === "ENOENT") return undefined;
                throw error;
            });
            const state = !current
                ? "new"
                : sha256(current) === sha256(data)
                  ? "unchanged"
                  : "changed";
            items.push({
                file: asset.path,
                state,
                changes: [],
                kept: [],
                replaced: [],
                required: [],
                detached: false,
                ...(state === "unchanged" ? {} : { contents: data }),
            });
        }
    return { items, warnings };
}
