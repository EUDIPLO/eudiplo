import assert from "node:assert/strict";
import { test } from "node:test";
import {
    brokenLinkReason,
    docsPage,
    frontMatter,
    headingIds,
} from "./pages.js";

test("headingIds slugs headings, numbers repeats, takes explicit ids and skips code", () => {
    const source = [
        "# Status lists",
        "## Manage status lists",
        "## Manage status lists",
        "## 2. Define the claims",
        "### `x5c` and [links](https://example.com) *stay* text",
        "## Status <code>list</code> <<b>>",
        "## Publish outside EUDIPLO {#publish}",
        "```bash",
        "# not a heading",
        "```",
    ].join("\n");
    assert.deepEqual(
        [...headingIds(source)],
        [
            "status-lists",
            "manage-status-lists",
            "manage-status-lists-1",
            "2-define-the-claims",
            "x5c-and-links-stay-text",
            "status-list-",
            "publish",
        ],
    );
});

test("frontMatter reads a value without quotes", () => {
    assert.equal(
        frontMatter("---\nslug: '/'\ntitle: Intro\n---\n# Intro", "slug"),
        "/",
    );
    assert.equal(frontMatter("# No front matter", "slug"), undefined);
});

test("docsPage maps files to addresses like Docusaurus", () => {
    assert.equal(docsPage("operate/kms.md", "# KMS").address, "operate/kms");
    assert.equal(
        docsPage("concepts/index.md", "# Concepts").address,
        "concepts",
    );
    assert.equal(
        docsPage("intro.md", "---\nslug: /\n---\n# Intro").address,
        "",
    );
    const renamed = docsPage(
        "upgrade/9.x-to-10.0.md",
        "---\nid: nine-to-ten\n---\n",
    );
    assert.equal(
        docsPage("operate/x.md", "---\nslug: renamed\n---\n").address,
        "operate/renamed",
    );
    assert.equal(renamed.id, "upgrade/nine-to-ten");
    assert.equal(renamed.address, "upgrade/nine-to-ten");
});

test("brokenLinkReason names a missing page or heading", () => {
    const pages = [
        docsPage("issuance/revocation.md", "## Manage status lists"),
    ];
    assert.equal(
        brokenLinkReason(pages, "issuance/revocation#manage-status-lists"),
        undefined,
    );
    assert.equal(brokenLinkReason(pages, "issuance/revocation"), undefined);
    assert.equal(brokenLinkReason(pages, "issuance/revocation/"), undefined);
    assert.equal(
        brokenLinkReason(pages, "issuance/revocations"),
        "no page issuance/revocations in apps/docs/docs",
    );
    assert.equal(
        brokenLinkReason(pages, "issuance/revocation#gone"),
        "the page has no heading #gone",
    );
});
