/**
 * Limits of the documents that a schema metadata JWT references. Anyone can
 * sign such a JWT, and the SDK is not bounded itself: it walks a schema
 * recursively, copies the full path of every claim into the query, and compares
 * each claim with every inherited one. Size alone does not limit that work.
 *
 * Bytes, nesting and name length apply to each document. Values and paths are
 * added up over all documents of one import, also those a type metadata
 * document extends.
 */
export const MAX_SCHEMA_BYTES = 256 * 1024;
export const MAX_SCHEMA_DEPTH = 32;
export const MAX_SCHEMA_NAME_LENGTH = 256;
export const MAX_IMPORT_VALUES = 10_000;
export const MAX_IMPORT_PATH_BYTES = 1024 * 1024;
export const MAX_TYPE_METADATA_EXTENDS = 4;

/** Bytes counted for an array position, which a claim path has as index or `null`. */
const ARRAY_STEP_BYTES = 8;

/**
 * Returns the check for the documents of one import. It returns a document
 * unchanged, since its digest covers the text as sent, and throws when the
 * document is not JSON or the import exceeds one of the limits above.
 *
 * The paths of all values together bound the claim paths of the query, since
 * the SDK creates at most one claim for a value.
 */
export function createSchemaLimiter(): (json: string) => string {
    let values = 0;
    let pathBytes = 0;

    const visit = (value: unknown, ownPathBytes: number): void => {
        values++;
        pathBytes += ownPathBytes;
        if (values > MAX_IMPORT_VALUES) {
            throw new Error(
                `the schemas have more than ${MAX_IMPORT_VALUES} values`,
            );
        }
        if (pathBytes > MAX_IMPORT_PATH_BYTES) {
            throw new Error(
                `the paths of the schemas exceed ${MAX_IMPORT_PATH_BYTES} bytes`,
            );
        }
        if (!value || typeof value !== "object") return;
        if (Array.isArray(value)) {
            for (const item of value) {
                visit(item, ownPathBytes + ARRAY_STEP_BYTES);
            }
            return;
        }
        for (const [name, member] of Object.entries(value)) {
            if (name.length > MAX_SCHEMA_NAME_LENGTH) {
                throw new Error(
                    `the schema has a member name longer than ${MAX_SCHEMA_NAME_LENGTH} characters`,
                );
            }
            // As in the JSON of the query, with quotes, escapes and comma.
            visit(
                member,
                ownPathBytes + Buffer.byteLength(JSON.stringify(name)) + 1,
            );
        }
    };

    return (json) => {
        // First, so that neither the parser nor the walk recurses deeply.
        assertBoundedNesting(json);
        visit(JSON.parse(json), 0);
        return json;
    };
}

/** Counts brackets outside of strings, in one pass. */
function assertBoundedNesting(json: string): void {
    let depth = 0;
    let inString = false;
    for (let i = 0; i < json.length; i++) {
        const char = json[i];
        if (inString) {
            if (char === "\\") i++;
            else if (char === '"') inString = false;
        } else if (char === '"') {
            inString = true;
        } else if (char === "{" || char === "[") {
            depth++;
        } else if (char === "}" || char === "]") {
            depth--;
        }
        if (depth > MAX_SCHEMA_DEPTH) {
            throw new Error(
                `the schema nests deeper than ${MAX_SCHEMA_DEPTH} levels`,
            );
        }
    }
}
