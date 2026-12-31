/** A configuration of a tenant that names another resource of the tenant. */
export interface ConfigurationReference<Kind extends string> {
    kind: Kind;
    /**
     * Configuration ID; absent for a configuration a tenant has once and for
     * one the caller may not read.
     */
    id?: string;
    description?: string;
}

/** A configuration that a change writes, with its new content. */
interface WrittenConfiguration<Kind extends string> {
    kind: Kind;
    id?: string;
    /**
     * The configuration in its stored shape, such as a document `spec`,
     * including the fields the change leaves as they are stored.
     */
    content: unknown;
}

/**
 * Configurations a change, such as a configuration import, writes or removes.
 * A written configuration replaces the stored one of the same kind and ID.
 */
export interface ReferencingChange<Kind extends string> {
    written: WrittenConfiguration<Kind>[];
    removed: { kind: Kind; id?: string }[];
}

function key(configuration: { kind: string; id?: string }): string {
    return `${configuration.kind}/${configuration.id ?? ""}`;
}

/**
 * The references that remain once `change` is applied: those of `stored`
 * whose configuration the change neither removes nor rewrites, and those of
 * written configurations whose new content names the resource.
 */
export function referencesAfterChange<Kind extends string>(
    stored: ConfigurationReference<Kind>[],
    change: ReferencingChange<Kind>,
    names: (kind: Kind, content: unknown) => boolean,
): ConfigurationReference<Kind>[] {
    const replaced = new Set([...change.written, ...change.removed].map(key));
    return [
        ...stored.filter((reference) => !replaced.has(key(reference))),
        ...change.written
            .filter(({ kind, content }) => names(kind, content))
            .map(({ kind, id }) =>
                id === undefined ? { kind } : { kind, id },
            ),
    ];
}

/**
 * The references without ID and description for the kinds the caller may not
 * read, so a refused delete does not reveal them; the count stays.
 */
export function configurationReferencesVisibleTo<Kind extends string>(
    references: ConfigurationReference<Kind>[],
    mayRead: (kind: Kind) => boolean,
): ConfigurationReference<Kind>[] {
    return references.map((reference) =>
        mayRead(reference.kind) ? reference : { kind: reference.kind },
    );
}

/** The noun for a kind of which a tenant has several configurations. */
interface ConfigurationNoun {
    singular: string;
    plural: string;
    /** Names one by its description instead of its ID, for generated IDs. */
    byDescription?: boolean;
}

/**
 * What a message calls each kind, in message order: a noun for a kind with
 * several configurations, a text for one a tenant has once.
 */
export type ConfigurationKindNames<Kind extends string> = Readonly<
    Record<Kind, string | ConfigurationNoun>
>;

/** Most configurations of one kind a message names. */
const NAMED_PER_KIND = 5;

function joinWithAnd(parts: string[]): string {
    return parts.length < 2
        ? (parts[0] ?? "")
        : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
}

/**
 * Names the configurations, such as `the issuance configuration and 1
 * credential config ("pid")`. A kind whose references carry no ID is only
 * counted, with the roles that show them.
 */
export function describeConfigurationReferences<Kind extends string>(
    references: ConfigurationReference<Kind>[],
    kindNames: ConfigurationKindNames<Kind>,
    readRoles?: (kind: Kind) => readonly string[],
): string {
    const parts = (Object.keys(kindNames) as Kind[]).flatMap((kind) => {
        const ofKind = references.filter(
            (reference) => reference.kind === kind,
        );
        if (ofKind.length === 0) return [];
        const name = kindNames[kind];
        if (typeof name === "string") return [name];
        const noun = `${ofKind.length} ${ofKind.length === 1 ? name.singular : name.plural}`;
        const labels = ofKind.flatMap(({ id, description }) => {
            const label = (name.byDescription && description) || id;
            return label === undefined ? [] : [JSON.stringify(label)];
        });
        if (labels.length === 0) {
            const roles = readRoles?.(kind) ?? [];
            return [
                roles.length > 0
                    ? `${noun} (${roles.join(" or ")} shows which)`
                    : noun,
            ];
        }
        const named = labels.slice(0, NAMED_PER_KIND);
        const more = ofKind.length - named.length;
        if (more > 0) named.push(`${more} more`);
        return [`${noun} (${joinWithAnd(named)})`];
    });
    return joinWithAnd(parts);
}
