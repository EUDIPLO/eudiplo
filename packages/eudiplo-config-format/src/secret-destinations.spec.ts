import { describe, expect, it } from "vitest";
import {
    invalidDestinationsMessage,
    readDestinations,
} from "./secret-destinations.js";

describe("readDestinations", () => {
    it("returns origins once each", () => {
        expect(
            readDestinations([
                "https://crm.example",
                "https://crm.example/",
                "http://localhost:8080",
                // Written as URL normalizes them.
                "https://CRM.example",
                "https://crm.example:443",
            ]),
        ).toEqual({
            origins: ["https://crm.example", "http://localhost:8080"],
        });
    });

    it("names every entry that is no origin", () => {
        expect(
            readDestinations([
                "https://crm.example/hooks",
                "crm.example",
                "ftp://crm.example",
                "https://user@crm.example",
                "https://crm.example?",
                "https://crm.example#x",
                "https://crm.example//",
                "https://ok.example",
            ]),
        ).toEqual({
            invalid: [
                "https://crm.example/hooks",
                "crm.example",
                "ftp://crm.example",
                "https://user@crm.example",
                "https://crm.example?",
                "https://crm.example#x",
                "https://crm.example//",
            ],
        });
    });

    it("names the refused entries and how to write an origin", () => {
        expect(invalidDestinationsMessage(["crm.example", "ftp://x"])).toBe(
            "'crm.example', 'ftp://x' is no origin; write scheme, host and port only, for example https://crm.example",
        );
    });
});
