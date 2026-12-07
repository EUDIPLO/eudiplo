import assert from "node:assert/strict";
import { test } from "node:test";
import { adoptersSection } from "./section.js";

const adopters = `# EUDIPLO Adopters

Intro.

## Adopters

| Organization | Role |
| --- | --- |
| Example | Issuer |

**Role**: \`Issuer\`.

## Add your organization

1. Fork the repository.
`;

test("keeps the table and its legend, drops the title and the other sections", () => {
    assert.equal(
        adoptersSection(adopters),
        "| Organization | Role |\n| --- | --- |\n| Example | Issuer |\n\n**Role**: `Issuer`.\n",
    );
});

test("reads up to the end of the file when the section is the last one", () => {
    assert.equal(
        adoptersSection("## Adopters\n\n| A |\n| --- |\n"),
        "| A |\n| --- |\n",
    );
});

test("fails when the section is missing", () => {
    assert.throws(
        () => adoptersSection("# EUDIPLO Adopters\n"),
        /no "## Adopters" section/,
    );
});

test("fails when the section has no table", () => {
    assert.throws(
        () => adoptersSection("## Adopters\n\nNone yet.\n"),
        /has no table/,
    );
});

test("reads CRLF line endings", () => {
    assert.equal(
        adoptersSection("## Adopters\r\n\r\n| A |\r\n| --- |\r\n"),
        "| A |\n| --- |\n",
    );
});

test("keeps a third-level heading and stops at the next second-level one", () => {
    assert.equal(
        adoptersSection(
            "## Adopters\n\n| A |\n| --- |\n\n### Note\n\nText.\n\n## Next\n",
        ),
        "| A |\n| --- |\n\n### Note\n\nText.\n",
    );
});

test("rejects characters that MDX reads as expressions or JSX, naming the line", () => {
    assert.throws(
        () => adoptersSection("## Adopters\n\n| A |\n| --- |\n| x <b> |\n"),
        /line 3 of the "## Adopters" section of ADOPTERS.md contains/,
    );
    assert.throws(
        () => adoptersSection("## Adopters\n\n| A |\n| --- |\n| {x} |\n"),
        /contains "\{"/,
    );
});

test("rejects relative links and accepts absolute ones", () => {
    assert.throws(
        () =>
            adoptersSection(
                "## Adopters\n\n| A |\n| --- |\n| [x](./CONTRIBUTING.MD) |\n",
            ),
        /links to "\.\/CONTRIBUTING.MD"; use an absolute https:\/\/ link/,
    );
    assert.equal(
        adoptersSection(
            "## Adopters\n\n| A |\n| --- |\n| [x](https://example.org/) |\n",
        ),
        "| A |\n| --- |\n| [x](https://example.org/) |\n",
    );
});

test("accepts mailto links and the characters inside inline code", () => {
    const body = "| A |\n| --- |\n| [x](mailto:a@example.org) `<name>` |\n";
    assert.equal(adoptersSection(`## Adopters\n\n${body}`), body);
});

test("rejects http and relative reference-style links", () => {
    assert.throws(
        () =>
            adoptersSection(
                "## Adopters\n\n| A |\n| --- |\n| [x](http://example.org/) |\n",
            ),
        /links to "http:/,
    );
    assert.throws(
        () =>
            adoptersSection("## Adopters\n\n| A |\n| --- |\n\n[x]: ./foo.md\n"),
        /links to "\.\/foo.md"/,
    );
});
