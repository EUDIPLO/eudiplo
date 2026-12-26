// PostgreSQL accepts optional braces and a hyphen after any group of four
// hex digits, without requiring UUID version/variant bits.
const UUID_GROUPS = "[0-9a-fA-F]{4}(-?[0-9a-fA-F]{4}){7}";
export const UUID_TEXT_PATTERN = `^(${UUID_GROUPS}|[{]${UUID_GROUPS}[}])$`;

/**
 * Compare UUID text by PostgreSQL identity, but leave other text (and all
 * SQLite identifiers) exact. Only trusted SQL expressions belong here.
 * Guard the cast so malformed legacy values do not abort a retention sweep.
 */
export function uuidTextExpression(
    expression: string,
    postgres: boolean,
): string {
    if (!postgres) return expression;
    return `(CASE WHEN ${expression} ~ '${UUID_TEXT_PATTERN}' THEN CAST(CAST(${expression} AS uuid) AS varchar) ELSE ${expression} END)`;
}
