import { describe, expect, it } from "vitest";
import {
    presentationRedirect,
    presentationRedirectProblem,
} from "./presentation-redirect.js";

const redirect = (uri: unknown, params: Record<string, string> = {}) =>
    presentationRedirect(uri, "session", params);

describe("presentationRedirect", () => {
    it.each([
        [
            "keeps an encoded query value encoded",
            "https://shop.example/done?next=%2Fcart%3Fa%3D1%26b%3D2",
            "https://shop.example/done?next=%2Fcart%3Fa%3D1%26b%3D2&response_code=c",
        ],
        [
            "encodes a percent sign that encodes nothing",
            "https://shop.example/done?promo=100%&b=5%zz&c=%2F",
            "https://shop.example/done?promo=100%25&b=5%25zz&c=%2F&response_code=c",
        ],
        [
            "does not rewrite the spaces of the query",
            "https://shop.example/done?a=1%202&b=3+4",
            "https://shop.example/done?a=1%202&b=3+4&response_code=c",
        ],
        [
            "keeps the fragment last",
            "https://shop.example/done#step",
            "https://shop.example/done?response_code=c#step",
        ],
        [
            "keeps the fragment last after a query",
            "https://shop.example/done?a=1#step?b",
            "https://shop.example/done?a=1&response_code=c#step?b",
        ],
        [
            "replaces every placeholder",
            "https://shop.example/{sessionId}?s={sessionId}#{sessionId}",
            "https://shop.example/session?s=session&response_code=c#session",
        ],
        [
            "replaces the encoded placeholder",
            "https://shop.example/%7BsessionId%7D?s=%7bsessionId%7d",
            "https://shop.example/session?s=session&response_code=c",
        ],
        [
            "accepts an app scheme",
            "com.example.shop://done/{sessionId}",
            "com.example.shop://done/session?response_code=c",
        ],
        [
            "accepts an app scheme without an authority",
            "com.example.shop:/done",
            "com.example.shop:/done?response_code=c",
        ],
        [
            "accepts http on any host",
            "http://shop.example/done",
            "http://shop.example/done?response_code=c",
        ],
        [
            "does not add an empty parameter after a trailing question mark",
            "https://shop.example/done?",
            "https://shop.example/done?response_code=c",
        ],
    ])("%s", (_name, uri, expected) => {
        expect(redirect(uri, { response_code: "c" })).toEqual({
            uri: expected,
        });
    });

    it("encodes the added values", () => {
        expect(
            redirect("https://shop.example/done", {
                error: "access_denied",
                error_description: "a b+c&d=e#f",
            }),
        ).toEqual({
            uri: "https://shop.example/done?error=access_denied&error_description=a%20b%2Bc%26d%3De%23f",
        });
    });

    it.each([
        "javascript:alert(1)",
        "JavaScript:alert(1)",
        " javascript:alert(1)",
        "java\nscript:alert(1)",
        "data:text/html,x",
        "vbscript:x",
        "file:///etc/passwd",
        "blob:https://shop.example/1",
        "about:blank",
    ])("refuses the scheme of %j", (uri) => {
        expect(redirect(uri)).toEqual({
            problem: expect.stringMatching(/^must not use the scheme [a-z]+:$/),
        });
    });

    it.each(["/done", "shop.example/done", "https://", "", "  "])(
        "refuses %j, which is not absolute",
        (uri) => {
            expect(redirect(uri)).toEqual({
                problem: "must be an absolute URI",
            });
        },
    );

    it.each([42, {}, null])("refuses %j from a webhook", (uri) => {
        expect(redirect(uri)).toEqual({ problem: "must be a string" });
    });
});

describe("presentationRedirectProblem", () => {
    it("accepts a placeholder anywhere, also in the host", () => {
        expect(
            presentationRedirectProblem("https://{sessionId}.shop.example/"),
        ).toBeUndefined();
    });

    it("names what is wrong", () => {
        expect(presentationRedirectProblem("/done")).toBe(
            "must be an absolute URI",
        );
        expect(presentationRedirectProblem("data:,x")).toBe(
            "must not use the scheme data:",
        );
    });
});
