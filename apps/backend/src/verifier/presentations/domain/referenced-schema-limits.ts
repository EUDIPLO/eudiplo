/**
 * Limits of the documents that a schema metadata JWT references. Anyone can
 * sign such a JWT, and the SDK is not bounded itself: it walks a schema
 * recursively, keeps the full path of every claim, and compares each claim
 * with every inherited one. Size alone does not limit that work.
 */
export const MAX_SCHEMA_BYTES = 256 * 1024;
export const MAX_SCHEMA_DEPTH = 64;
export const MAX_SCHEMA_VALUES = 10_000;
export const MAX_SCHEMA_NAME_LENGTH = 256;
export const MAX_TYPE_METADATA_EXTENDS = 4;

/**
 * Returns the document unchanged, since its digest covers the text as sent,
 * unless it exceeds one of the limits above. Throws as well when it is not JSON.
 */
export function assertWithinSchemaLimits(json: string): string {
    // First, so that neither the parser nor the walk below recurses deeply.
    assertBoundedNesting(json);

    let values = 0;
    const visit = (value: unknown): void => {
        if (++values > MAX_SCHEMA_VALUES) {
            throw new Error(
                `the schema has more than ${MAX_SCHEMA_VALUES} values`,
            );
        }
        if (!value || typeof value !== "object") return;
        if (Array.isArray(value)) {
            value.forEach(visit);
            return;
        }
        for (const [name, member] of Object.entries(value)) {
            if (name.length > MAX_SCHEMA_NAME_LENGTH) {
                throw new Error(
                    `the schema has a member name longer than ${MAX_SCHEMA_NAME_LENGTH} characters`,
                );
            }
            visit(member);
        }
    };
    visit(JSON.parse(json));
    return json;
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
