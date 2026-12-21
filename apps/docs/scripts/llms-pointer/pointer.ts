// Adds a pointer to llms.txt near the top of the Markdown copy of a page, so
// an agent that fetched one page (page.md) can find the index of all pages.

/** The line added to every Markdown copy, as a blockquote. */
export function llmsPointerLine(llmsTxtUrl: string): string {
    return `> Index of the whole documentation for AI agents: ${llmsTxtUrl}`;
}

/**
 * Inserts the pointer right after the page's first-level heading, or at the
 * top when the copy does not start with one. A copy that already has the
 * pointer is returned unchanged, so running the script twice is harmless.
 */
export function addLlmsPointer(markdown: string, llmsTxtUrl: string): string {
    const pointer = llmsPointerLine(llmsTxtUrl);
    if (markdown.includes(pointer)) {
        return markdown;
    }
    const heading = /^# [^\n]*\n/.exec(markdown);
    if (!heading) {
        return `${pointer}\n\n${markdown}`;
    }
    const end = heading[0].length;
    return `${markdown.slice(0, end)}\n${pointer}\n${markdown.slice(end)}`;
}
