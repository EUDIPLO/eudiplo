import { describe, expect, it } from "vitest";
import {
    type ConfigurationKindNames,
    configurationReferencesVisibleTo,
    describeConfigurationReferences,
    referencesAfterChange,
} from "./configuration-reference.js";

type Kind = "Settings" | "Card" | "Client";

const kindNames: ConfigurationKindNames<Kind> = {
    Settings: "the settings",
    Card: { singular: "card", plural: "cards" },
    Client: { singular: "client", plural: "clients", byDescription: true },
};

const card = (id: string) => ({ kind: "Card" as const, id });

describe("describeConfigurationReferences", () => {
    it("names the kinds in their order, whatever the order of the references", () => {
        expect(
            describeConfigurationReferences(
                [
                    { kind: "Client", id: "3f2b", description: "Shop" },
                    card("pid"),
                    card("mdl"),
                    { kind: "Settings" },
                ],
                kindNames,
            ),
        ).toBe('the settings, 2 cards ("pid" and "mdl") and 1 client ("Shop")');
    });

    it("names a configuration without description by its ID", () => {
        expect(
            describeConfigurationReferences(
                [{ kind: "Client", id: "3f2b" }],
                kindNames,
            ),
        ).toBe('1 client ("3f2b")');
    });

    it("names at most five configurations of a kind", () => {
        expect(
            describeConfigurationReferences(
                ["a", "b", "c", "d", "e", "f", "g"].map(card),
                kindNames,
            ),
        ).toBe('7 cards ("a", "b", "c", "d", "e" and 2 more)');
    });

    it("only counts configurations without ID, with the roles that show them", () => {
        const hidden = [{ kind: "Card" as const }, { kind: "Card" as const }];

        expect(describeConfigurationReferences(hidden, kindNames)).toBe(
            "2 cards",
        );
        expect(
            describeConfigurationReferences(hidden, kindNames, () => [
                "cards:read",
                "admin",
            ]),
        ).toBe("2 cards (cards:read or admin shows which)");
    });

    it("is empty without references", () => {
        expect(describeConfigurationReferences([], kindNames)).toBe("");
    });
});

describe("configurationReferencesVisibleTo", () => {
    it("leaves ID and description out of the kinds the caller may not read", () => {
        expect(
            configurationReferencesVisibleTo<Kind>(
                [
                    { kind: "Card", id: "pid", description: "PID" },
                    { kind: "Client", id: "3f2b", description: "Shop" },
                ],
                (kind) => kind === "Card",
            ),
        ).toEqual([
            { kind: "Card", id: "pid", description: "PID" },
            { kind: "Client" },
        ]);
    });
});

describe("referencesAfterChange", () => {
    const names = (_kind: Kind, content: unknown) => content === "names it";

    it("keeps stored references the change neither rewrites nor removes", () => {
        expect(
            referencesAfterChange<Kind>(
                [card("kept"), card("rewritten"), card("removed")],
                {
                    written: [
                        { kind: "Card", id: "rewritten", content: "other" },
                    ],
                    removed: [{ kind: "Card", id: "removed" }],
                },
                names,
            ),
        ).toEqual([card("kept")]);
    });

    it("adds written configurations whose new content names the resource", () => {
        expect(
            referencesAfterChange<Kind>(
                [{ kind: "Settings" }],
                {
                    written: [
                        { kind: "Settings", content: "names it" },
                        { kind: "Card", id: "new", content: "names it" },
                        { kind: "Card", id: "other", content: "other" },
                    ],
                    removed: [],
                },
                names,
            ),
        ).toEqual([{ kind: "Settings" }, card("new")]);
    });

    it("tells configurations of different kinds with the same ID apart", () => {
        expect(
            referencesAfterChange<Kind>(
                [card("same")],
                { written: [], removed: [{ kind: "Client", id: "same" }] },
                names,
            ),
        ).toEqual([card("same")]);
    });
});
