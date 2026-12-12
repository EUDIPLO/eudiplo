import { describe, expect, it } from "vitest";
import { walletReturnUrl } from "./authentic-source-authorization.js";

const ISS = "https://issuer.example/issuers/t1";

describe("walletReturnUrl", () => {
    it("adds the wallet's state and the issuer", () => {
        const url = new URL(
            walletReturnUrl(
                { redirectUri: "https://wallet.example/cb?x=1", state: "s" },
                ISS,
            ) as string,
        );
        expect(url.origin + url.pathname).toBe("https://wallet.example/cb");
        expect(url.searchParams.get("x")).toBe("1");
        expect(url.searchParams.get("state")).toBe("s");
        expect(url.searchParams.get("iss")).toBe(ISS);
    });

    it("leaves out a state the wallet did not send", () => {
        const url = new URL(
            walletReturnUrl({ redirectUri: "https://wallet.example/cb" }, ISS)!,
        );
        expect(url.searchParams.has("state")).toBe(false);
    });

    it.each([
        "eudi-wallet://callback",
        "http://localhost:8080/cb",
        "http://127.0.0.1/cb",
        "http://[::1]/cb",
    ])("follows %s", (redirectUri) => {
        expect(walletReturnUrl({ redirectUri }, ISS)).toBeDefined();
    });

    it.each([
        undefined,
        "not a url",
        "javascript:alert(1)",
        "data:text/html,<p>x</p>",
        "file:///etc/passwd",
        "http://wallet.example/cb",
    ])("does not follow %s", (redirectUri) => {
        expect(walletReturnUrl({ redirectUri }, ISS)).toBeUndefined();
    });
});
