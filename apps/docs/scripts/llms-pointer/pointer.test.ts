import assert from "node:assert/strict";
import { test } from "node:test";
import { addLlmsPointer, llmsPointerLine } from "./pointer.js";

const url = "https://docs.example.org/llms.txt";
const pointer = llmsPointerLine(url);

test("addLlmsPointer puts the pointer right after the first-level heading", () => {
    const page = "# Issuance\n\n> Summary.\n\n## Choose a flow\n";
    assert.equal(
        addLlmsPointer(page, url),
        "# Issuance\n\n> Index of the whole documentation for AI agents: https://docs.example.org/llms.txt\n\n> Summary.\n\n## Choose a flow\n",
    );
});

test("addLlmsPointer puts the pointer at the top when the page has no first-level heading", () => {
    assert.equal(addLlmsPointer("Some text.\n", url), `${pointer}\n\nSome text.\n`);
    assert.equal(addLlmsPointer("## Section\n", url), `${pointer}\n\n## Section\n`);
});

test("addLlmsPointer leaves a page that already has the pointer unchanged", () => {
    const once = addLlmsPointer("# Title\n\nBody.\n", url);
    assert.equal(addLlmsPointer(once, url), once);
});
