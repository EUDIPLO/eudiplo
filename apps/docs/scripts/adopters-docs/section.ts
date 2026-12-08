/**
 * Returns the body of the "## Adopters" section of ADOPTERS.md: everything
 * between that heading and the next second-level heading, trimmed. The docs
 * page (showcase.md) brings its own heading and its own instructions, so the
 * title, the introduction and the "Add your organization" part are left out.
 */
export function adoptersSection(markdown: string): string {
    const lines = markdown.split(/\r?\n/);
    const start = lines.findIndex((line) => line.trim() === "## Adopters");
    if (start === -1) {
        throw new Error('ADOPTERS.md has no "## Adopters" section');
    }
    const rest = lines.slice(start + 1);
    const end = rest.findIndex((line) => /^##\s/.test(line));
    const body = (end === -1 ? rest : rest.slice(0, end)).join("\n").trim();
    if (!body.split("\n").some((line) => line.startsWith("|"))) {
        throw new Error(
            'The "## Adopters" section of ADOPTERS.md has no table',
        );
    }
    checkRendersInMdx(body);
    return `${body}\n`;
}

/**
 * The section is imported into the docs as an MDX partial, where "{", "}" and
 * "<" outside inline code start expressions or JSX, and a relative link breaks
 * the build (onBrokenLinks: "throw"). Reject both with the line, so a
 * contributor sees what to change in ADOPTERS.md instead of a Docusaurus
 * compile error.
 */
function checkRendersInMdx(body: string): void {
    body.split("\n").forEach((line, index) => {
        const where = `line ${index + 1} of the "## Adopters" section of ADOPTERS.md`;
        const text = line.replace(/`[^`]*`/g, "");
        if (/[{}<]/.test(text)) {
            throw new Error(
                `${where} contains "{", "}" or "<", which the docs page cannot render: ${line}`,
            );
        }
        const targets = [
            ...[...text.matchAll(/\]\(([^)\s]+)/g)].map((match) => match[1]),
            ...[...text.matchAll(/^\s*\[[^\]]+\]:\s*(\S+)/g)].map(
                (match) => match[1],
            ),
        ];
        for (const target of targets) {
            if (!/^(https:|mailto:)/.test(target)) {
                throw new Error(
                    `${where} links to "${target}"; use an absolute https:// link: ${line}`,
                );
            }
        }
    });
}
