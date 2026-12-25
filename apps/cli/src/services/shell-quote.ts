/**
 * Quotes `value` as one POSIX shell word, for commands the CLI prints for the
 * operator to paste. Values without special characters stay as they are.
 */
export function shellQuote(value: string): string {
    return /^[\w@%+=:,./-]+$/.test(value)
        ? value
        : `'${value.replaceAll("'", String.raw`'\''`)}'`;
}
