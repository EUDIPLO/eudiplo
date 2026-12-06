import { Command } from "commander";
import { describe, expect, it } from "vitest";
import { renderCommandReference } from "./render.js";

function program(): Command {
    const root = new Command("eudiplo");
    root.command("write").description("writes ${env:X} to <file>");
    return root;
}

describe("renderCommandReference", () => {
    it("escapes MDX syntax in Markdown prose, not in the help blocks", () => {
        const markdown = renderCommandReference(program(), "markdown");

        // The docs compile the reference as MDX.
        expect(markdown).toContain("writes $\\{env:X\\} to &lt;file>");
        expect(markdown).toMatch(
            /```text\n[\s\S]*writes \$\{env:X\} to <file>/,
        );
    });

    it("keeps descriptions as written in the text reference", () => {
        expect(renderCommandReference(program(), "text")).toContain(
            "writes ${env:X} to <file>",
        );
    });
});
