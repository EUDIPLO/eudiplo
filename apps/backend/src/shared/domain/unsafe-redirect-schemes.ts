/**
 * Schemes a browser must never be sent to: they run code or read local data.
 * Written as `URL.protocol` returns them.
 */
export const UNSAFE_REDIRECT_SCHEMES: ReadonlySet<string> = new Set([
    "javascript:",
    "data:",
    "vbscript:",
    "file:",
    "blob:",
    "about:",
]);
