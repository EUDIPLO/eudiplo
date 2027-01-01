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
import {
    compareCodePoints,
    TENANT_FOLDER_IMAGES,
} from "@eudiplo/config-format/tenant-folder.js";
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

interface LocalFolder {
    documents: Map<string, LocalDocument>;
    /** Every file of the folder's layout, in lower case. */
    taken: Set<string>;
    /** Why a file was not read, by its path in lower case. */
    unread: Map<string, { file: string; reason: string }>;
}

/** What a file is to a pull, given whether it exists and equals the export. */
const stateOf = (exists: boolean, same: boolean): PullItem["state"] => {
    if (!exists) return "new";
    return same ? "unchanged" : "changed";
};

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

/**
 * `value` without the `null` properties that `like`, the file, leaves out.
 * The export writes an unset field as `null`; for a field the file does not
 * name either, that is no difference. A `null` stays where the file names
 * the field: on import it clears the value, while a field left out keeps
 * the stored one. An element of an array that is `null` stays; the fields of
 * an element that is an object are treated like any other.
 */
function withoutNewNulls<T>(value: T, like: unknown): T {
    if (Array.isArray(value)) {
        const items = Array.isArray(like) ? like : [];
        return value.map((item, index) =>
            withoutNewNulls(item, items[index]),
        ) as T;
    }
    if (!value || typeof value !== "object") return value;
    const file: Json =
        like && typeof like === "object" && !Array.isArray(like)
            ? (like as Json)
            : {};
    const isEmptyObject = (item: unknown) =>
        !!item &&
        typeof item === "object" &&
        !Array.isArray(item) &&
        Object.keys(item).length === 0;
    return Object.fromEntries(
        Object.entries(value)
            .filter(([key, item]) => item !== null || Object.hasOwn(file, key))
            .map(([key, item]) => [key, withoutNewNulls(item, file[key])])
            // An object of unset fields only, which the file leaves out too.
            .filter(
                ([key, item]) =>
                    Object.hasOwn(file, key as string) ||
                    !isEmptyObject(item) ||
                    isEmptyObject((value as Json)[key as string]),
            ),
    ) as T;
}

/**
 * `value` with the keys of each object in the order `like` has them, new
 * keys after them in code-point order, so that a changed file differs from
 * the one in Git only where its values do.
 */
function orderedLike(value: unknown, like: unknown): unknown {
    if (Array.isArray(value)) {
        const items = Array.isArray(like) ? like : [];
        return value.map((item, index) => orderedLike(item, items[index]));
    }
    if (!value || typeof value !== "object") return value;
    const source = value as Json;
    const known =
        like && typeof like === "object" && !Array.isArray(like)
            ? (like as Json)
            : {};
    const keys = [
        ...Object.keys(known).filter((key) => Object.hasOwn(source, key)),
        ...Object.keys(source)
            .filter((key) => !Object.hasOwn(known, key))
            .sort(compareCodePoints),
    ];
    return Object.fromEntries(
        keys.map((key) => [key, orderedLike(source[key], known[key])]),
    );
}

/**
 * A changed file as text: the envelope in the order a new file has
 * (`$schema`, `metadata`, `spec`), the keys below it in the order of the
 * file ({@link orderedLike}).
 */
function serializeLike(document: Json, file: Json): string {
    const { $schema, metadata, spec } = document;
    return `${JSON.stringify(
        {
            $schema,
            ...(metadata && Object.keys(metadata).length
                ? { metadata: orderedLike(metadata, file.metadata) }
                : {}),
            spec: orderedLike(spec, file.spec),
        },
        null,
        2,
    )}\n`;
}

const within = (path: string, parents: string[]): boolean =>
    parents.some((parent) => path === parent || path.startsWith(`${parent}/`));

/**
 * The document of a folder file of `kind`, a bare file (a `kms.json`)
 * wrapped. Throws the reason when the file is no document of that kind.
 */
async function readLocalDocument(
    tenantRoot: string,
    file: string,
    kind: ConfigResourceKind,
): Promise<{ document: ConfigFile; bare: boolean }> {
    const parsed = JSON.parse(await readFile(join(tenantRoot, file), "utf8"));
    const bare = !isConfigDocument(parsed);
    if (bare && !acceptsBareConfigFile(kind))
        throw new Error(
            "no document envelope; run eudiplo config upgrade first",
        );
    const document = bare
        ? (wrapBare(kind, parsed, file) as ConfigFile)
        : (parsed as ConfigFile);
    const found = normalizeDocument(document).kind;
    if (found !== kind) throw new Error(`contains ${found}, expected ${kind}`);
    return { document, bare };
}

/**
 * The documents of a tenant folder by `<Kind>/<id>`. A file is found by the
 * ID in its spec, not by its name, as the startup import reads it. A file
 * that cannot be read as a document of its kind is reported and its path is
 * remembered, so that no pulled resource is written over it.
 */
async function localDocuments(tenantRoot: string): Promise<LocalFolder> {
    const documents = new Map<string, LocalDocument>();
    const taken = new Set<string>();
    const unread = new Map<string, { file: string; reason: string }>();
    const files: { file: string; kind: ConfigResourceKind }[] = [];
    for (const resource of folderResources())
        for (const file of await resourceFiles(tenantRoot, resource))
            files.push({ file, kind: resource.kind });
    for (const { file, kind } of files) {
        taken.add(file.toLowerCase());
        try {
            const read = await readLocalDocument(tenantRoot, file, kind);
            const key = keyOf(kind, resourceId(read.document));
            const other = documents.get(key);
            if (other) throw new Error(`${key} is also in ${other.file}`);
            documents.set(key, { file, ...read });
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
    const metadata: Json = { ...local.metadata };
    const generation = exported.metadata?.generation ?? 1;
    if (generation > (metadata.generation ?? 1))
        metadata.generation = generation;
    const document: Json = {
        $schema: exported.$schema,
        // A file without metadata gets none, unless the generation is raised.
        ...(local.metadata !== undefined || Object.keys(metadata).length
            ? { metadata }
            : {}),
        spec: withoutNewNulls(exported.spec, local.spec),
    };

    const kept: string[] = [];
    for (const path of requirementPaths) {
        const value = valueAt(local, path);
        if (value !== undefined && setAt(document, path, value))
            kept.push(path);
    }

    const replaced = restorePlaceholders(
        kind,
        document,
        local,
        kept,
        env,
        tenantId,
    );
    return { document, kept, replaced };
}

/**
 * Puts the placeholders of the file back into `document` where, filled from
 * `env`, they give what the instance holds.
 *
 * @returns every placeholder of the file that did not survive
 */
function restorePlaceholders(
    kind: ConfigResourceKind,
    document: Json,
    local: Json,
    kept: string[],
    env: Record<string, string | undefined>,
    tenantId: string,
): PullItem["replaced"] {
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
        const restorable = value !== raw && !within(path, kept);
        if (restorable && valueAt(document, path) === value)
            setAt(document, path, raw);
    }

    // Every placeholder of the file, filled in or not.
    const pointers = new Map<string, string>();
    for (const { path, placeholder } of readConfigFileValues(
        read.spec,
        escaped ? "resolve" : "none",
    ).placeholders)
        if (!pointers.has(`/spec${path}`))
            pointers.set(`/spec${path}`, placeholder);
    return [...pointers]
        .filter(
            ([pointer]) =>
                !within(pointer, kept) &&
                stableConfigJson(valueAt(document, pointer)) !==
                    stableConfigJson(valueAt(local, pointer)),
        )
        .map(([path, placeholder]) => ({ path, placeholder }));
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
 * Where a resource without a local file is written: the path the export
 * names. Refuses a path that holds something else, which a pull never
 * replaces.
 */
async function newFilePath(
    tenantRoot: string,
    local: LocalFolder,
    file: string,
    key: string,
): Promise<string> {
    if (local.taken.has(file.toLowerCase())) {
        // The warnings are printed after the plan, which this ends.
        const reason = local.unread.get(file.toLowerCase())?.reason;
        const why = reason ? ` (${reason})` : "";
        throw new Error(
            `${file} exists, but does not hold ${printable(key)}${why}. Fix or move the file, then pull again.`,
        );
    }
    // Whatever else is there, such as a symbolic link, which the folder's
    // files do not include.
    const other = await lstat(join(tenantRoot, ...file.split("/"))).catch(
        () => undefined,
    );
    if (other)
        throw new Error(
            `${file} exists, but is not a file that holds ${printable(key)}. Fix or move it, then pull again.`,
        );
    return file;
}

/** What a pull does with one exported document that has a local file. */
function planExisting(
    kind: ConfigResourceKind,
    exported: Json,
    existing: LocalDocument,
    requirementPaths: string[],
    env: Record<string, string | undefined>,
    tenantId: string,
): Pick<PullItem, "state" | "changes" | "kept" | "replaced" | "contents"> {
    const merged = mergeDocument(
        kind,
        exported,
        existing.document,
        requirementPaths,
        env,
        tenantId,
    );
    // A bare file has no version of its own: one that differs only in the
    // version it was wrapped with stays as it is.
    const compared = existing.bare
        ? { ...merged.document, $schema: existing.document.$schema }
        : merged.document;
    const scope = { type: "tenant" as const, tenantId };
    // The secret fields of both sides, so that no value of one is shown even
    // where the export lists no requirement for it.
    const sensitive = [existing.document.spec, merged.document.spec].flatMap(
        (spec) =>
            secretFieldValues(kind, spec, scope).map((field) =>
                field.at.join("."),
            ),
    );
    const state = stateOf(
        true,
        stableConfigJson(existing.document) === stableConfigJson(compared),
    );
    return {
        state,
        changes: configChanges(existing.document, compared, sensitive),
        kept: merged.kept,
        replaced: merged.replaced,
        ...(state === "unchanged"
            ? {}
            : {
                  contents: serializeLike(merged.document, existing.document),
              }),
    };
}

/** What a pull does with one image of the export. */
async function planImage(
    tenantRoot: string,
    asset: ConfigBundle["assets"][number],
): Promise<PullItem> {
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
    const state = stateOf(
        current !== undefined,
        current !== undefined && sha256(current) === sha256(data),
    );
    return {
        file: asset.path,
        state,
        changes: [],
        kept: [],
        replaced: [],
        required: [],
        detached: false,
        ...(state === "unchanged" ? {} : { contents: data }),
    };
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
        const id = resourceId(exported as ConfigFile);
        const key = keyOf(kind, id);
        if (!wanted.has(key)) continue;
        const requirements = bundle.manifest.requirements.filter(
            (requirement) =>
                requirement.resource.kind === kind &&
                requirement.resource.id === id,
        );
        const existing = local.documents.get(key);
        const planned = existing
            ? planExisting(
                  kind,
                  exported,
                  existing,
                  requirements.map((requirement) => requirement.path),
                  env,
                  basename(tenantRoot),
              )
            : {
                  state: "new" as const,
                  changes: [],
                  kept: [] as string[],
                  replaced: [],
                  // A new file is what a folder export writes.
                  contents: serializeForFolder(exported),
              };
        items.push({
            resource: key,
            file:
                existing?.file ??
                (await newFilePath(tenantRoot, local, paths.get(key)!, key)),
            ...planned,
            required: requirements
                .filter(
                    (requirement) => !planned.kept.includes(requirement.path),
                )
                .map((requirement) => ({
                    path: requirement.path,
                    code: requirement.code,
                    value: requirementValue(requirement),
                })),
            detached: detached.has(key),
        });
    }

    // Images belong to no resource, so a pull of named resources leaves them.
    if (!selection.resources.length)
        for (const asset of bundle.assets)
            items.push(await planImage(tenantRoot, asset));
    return { items, warnings };
}
