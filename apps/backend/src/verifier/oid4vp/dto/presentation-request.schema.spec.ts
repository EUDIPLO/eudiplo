import { describe, expect, it } from "vitest";
import { PresentationRequestSchema } from "./presentation-request.schema.js";

describe("PresentationRequestSchema redirectUri", () => {
    const parse = (redirectUri: string) =>
        PresentationRequestSchema.safeParse({
            response_type: "uri",
            requestId: "pid",
            redirectUri,
        });

    it.each([
        "https://shop.example/done?session={sessionId}",
        "com.example.shop://done",
        // No redirect, also when the presentation configuration has one.
        "",
    ])("accepts %j", (redirectUri) => {
        expect(parse(redirectUri).success).toBe(true);
    });

    it.each([
        ["/done", "redirectUri must be an absolute URI"],
        ["data:text/html,x", "redirectUri must not use the scheme data:"],
    ])("rejects %j", (redirectUri, message) => {
        expect(parse(redirectUri).error?.issues).toEqual([
            expect.objectContaining({ path: ["redirectUri"], message }),
        ]);
    });
});

describe("PresentationRequestSchema inline webhook", () => {
    const body = (url: string) => ({
        response_type: "uri",
        requestId: "pid",
        webhook: { url, auth: { type: "none" } },
    });

    it("accepts an inline webhook", () => {
        expect(
            PresentationRequestSchema.safeParse(body("https://hooks.example"))
                .success,
        ).toBe(true);
    });

    it("rejects an inline webhook with an empty URL", () => {
        const result = PresentationRequestSchema.safeParse(body(""));

        expect(result.error?.issues.map(({ path }) => path)).toEqual([
            ["webhook", "url"],
        ]);
    });
});
