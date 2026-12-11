// The published pages of apps/docs/docs, their doc ids, addresses and heading anchors.
// Used by check-sidebar-orphans.ts and by the Web Client's link check
// (apps/client/scripts/check-docs-links.mts), which loads this file with plain Node: keep it
// free of relative imports and of TypeScript that Node cannot strip (enums, namespaces).
import { readdir, readFile } from "node:fs/promises";
import { join, posix, relative, sep } from "node:path";

export interface DocsPage {
    /** Path below the docs folder, such as `issuance/revocation.md`. */
    path: string;
    /** Doc id as the sidebar names it, honoring front matter `id`. */
    id: string;
    /** Address below the site root, honoring `slug` and `index` files; "" is the home page. */
    address: string;
    /** Anchors of the page's headings. */
    headings: Set<string>;
}

/** A front matter value of a page, without quotes. */
export function frontMatter(source: string, key: string): string | undefined {
    const block = /^---\n([\s\S]*?)\n---/.exec(source)?.[1] ?? "";
    return new RegExp(`^${key}:\\s*["']?([^"'\\n]+?)["']?\\s*$`, "m").exec(
        block,
    )?.[1];
}

/**
 * The text of a heading without its inline HTML tags: everything from a `<` up to the next `>`
 * goes. Only used to compute anchors, which keep letters, digits, `_` and `-` alone.
 */
function withoutTags(text: string): string {
    let result = "";
    let inTag = false;
    for (const char of text) {
        if (char === "<") inTag = true;
        else if (char === ">") inTag = false;
        else if (!inTag) result += char;
    }
    return result;
}

/**
 * The anchors Docusaurus gives the headings of a page: an explicit `{#id}`, or the heading text
 * slugged like github-slugger, with `-1`, `-2` for repeated headings. Skips code fences.
 */
export function headingIds(source: string): Set<string> {
    const ids = new Set<string>();
    const seen = new Map<string, number>();
    let inFence = false;
    for (const line of source.split("\n")) {
        if (/^\s*(```|~~~)/.test(line)) inFence = !inFence;
        const heading = inFence ? null : /^#{1,6}\s+(.+?)\s*#*\s*$/.exec(line);
        if (!heading) continue;
        const explicit = /\{#([^}]+)\}\s*$/.exec(heading[1]);
        if (explicit) {
            ids.add(explicit[1]);
            continue;
        }
        const text = withoutTags(heading[1])
            .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
            .replace(/[`*~]/g, "");
        const base = text
            .toLowerCase()
            .replace(/[^\p{L}\p{N}\p{M}\s_-]/gu, "")
            .replace(/ /g, "-");
        const count = seen.get(base) ?? 0;
        seen.set(base, count + 1);
        ids.add(count === 0 ? base : `${base}-${count}`);
    }
    return ids;
}

/** The doc id, address and headings of a page at `path` below the docs folder. */
export function docsPage(path: string, source: string): DocsPage {
    const base = path.replace(/\.mdx?$/, "");
    const dir = posix.dirname(base) === "." ? "" : posix.dirname(base);
    const customId = frontMatter(source, "id");
    const id = customId ? posix.join(dir, customId) : base;
    const slug = frontMatter(source, "slug");
    let address = id.replace(/(^|\/)index$/, "");
    if (slug)
        address = slug.startsWith("/") ? slug.slice(1) : posix.join(dir, slug);
    return {
        path,
        id,
        address: address.replace(/\/$/, ""),
        headings: headingIds(source),
    };
}

/** Every published page: `.md`/`.mdx` files outside `_`-prefixed paths (partials, generated content). */
export async function publishedPages(docsDir: string): Promise<DocsPage[]> {
    const pages: DocsPage[] = [];
    for (const entry of await readdir(docsDir, {
        withFileTypes: true,
        recursive: true,
    })) {
        if (!entry.isFile() || !/\.mdx?$/.test(entry.name)) continue;
        const file = join(entry.parentPath, entry.name);
        const path = relative(docsDir, file).split(sep).join("/");
        if (path.split("/").some((segment) => segment.startsWith("_")))
            continue;
        pages.push(docsPage(path, await readFile(file, "utf8")));
    }
    return pages;
}

/**
 * Why a link below the site root, such as `issuance/revocation#manage-status-lists`, leads
 * nowhere, or undefined when its page and heading exist.
 */
export function brokenLinkReason(
    pages: DocsPage[],
    link: string,
): string | undefined {
    const [path, anchor] = link.split("#");
    const page = pages.find(
        (candidate) => candidate.address === path.replace(/\/$/, ""),
    );
    if (!page) return `no page ${path || "(home)"} in apps/docs/docs`;
    if (anchor && !page.headings.has(anchor))
        return `the page has no heading #${anchor}`;
    return undefined;
}
