/** 32 hex digits with an optional hyphen after each group of four. */
const UUID_DIGITS = /^(?:[0-9a-f]{4}-?){7}[0-9a-f]{4}$/i;

/**
 * The lowercase 8-4-4-4-12 spelling of a UUID in any spelling PostgreSQL
 * reads as a `uuid`: upper case, in braces, without hyphens. Text that is no
 * UUID is returned unchanged.
 *
 * Use it before comparing an ID from a request with one stored as text: only
 * a `uuid` column finds the other spellings by itself.
 */
export function canonicalUuid(text: string): string {
    const bare =
        text.startsWith("{") && text.endsWith("}") ? text.slice(1, -1) : text;
    if (!UUID_DIGITS.test(bare)) return text;
    const digits = bare.replaceAll("-", "").toLowerCase();
    return [
        digits.slice(0, 8),
        digits.slice(8, 12),
        digits.slice(12, 16),
        digits.slice(16, 20),
        digits.slice(20),
    ].join("-");
}
