/**
 * Checks that every documentation link of the Web Client leads to a page, and a heading, that
 * exists in apps/docs: the pages that routes name (src/app/docs/docs-pages.ts) and every
 * https://docs.eudiplo.com/ address in the client's templates and code. A docs page that is
 * renamed or a heading that is reworded then fails CI instead of sending users to a 404.
 * A link to the former address, docs.eudiplo.dev, fails too.
 * How pages and anchors are read is tested with the docs tooling (apps/docs/scripts/docs-pages).
 *
 * Run with `pnpm --filter @eudiplo/client check:docs-links` (plain Node, no build needed).
 */
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { brokenLinkReason, publishedPages } from '../../docs/scripts/docs-pages/pages.ts';
import { DOCS_BASE_URL, DOCS_PAGES } from '../src/app/docs/docs-pages.ts';

const clientRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const sourceRoot = join(clientRoot, 'src');

const links = new Map<string, string[]>();
const addLink = (link: string, from: string) => links.set(link, [...(links.get(link) ?? []), from]);

for (const [name, page] of Object.entries(DOCS_PAGES)) addLink(page, `DOCS_PAGES.${name}`);
const addressPattern = /https:\/\/[^"'`\s)<>]+/g;
const formerAddress = 'docs.eudiplo.dev';
const problems: string[] = [];
for (const entry of readdirSync(sourceRoot, { recursive: true, withFileTypes: true })) {
  if (!entry.isFile() || !/\.(html|ts)$/.test(entry.name) || entry.name.endsWith('.spec.ts')) {
    continue;
  }
  const file = join(entry.parentPath, entry.name);
  const source = readFileSync(file, 'utf8');
  if (source.includes(formerAddress)) {
    problems.push(`${relative(clientRoot, file)}: links to ${formerAddress}, use ${DOCS_BASE_URL}`);
  }
  for (const match of source.matchAll(addressPattern)) {
    if (!match[0].startsWith(DOCS_BASE_URL)) continue;
    addLink(match[0].slice(DOCS_BASE_URL.length), relative(clientRoot, file));
  }
}

const pages = await publishedPages(join(clientRoot, '..', 'docs', 'docs'));
for (const [link, sources] of links) {
  const reason = brokenLinkReason(pages, link);
  if (!reason) continue;
  problems.push(`${DOCS_BASE_URL}${link}: ${reason}`);
  problems.push(...sources.map((source) => `    linked from ${source}`));
}

if (problems.length > 0) {
  console.error('Documentation links of the Web Client to fix:\n');
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log(`${links.size} documentation links of the Web Client lead to existing pages.`);
