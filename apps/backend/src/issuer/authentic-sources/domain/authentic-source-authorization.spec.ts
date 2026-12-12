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

    it("adds an error before the wallet's own parameters, without the auth_session", () => {
        const url = new URL(
            walletReturnUrl(
                {
                    redirectUri: "https://wallet.example/cb",
                    state: "s",
                    authSession: "a-1",
                },
                ISS,
                { error: "access_denied", state: "forged", iss: "forged" },
            ) as string,
        );
        expect(url.searchParams.get("error")).toBe("access_denied");
        // An auth_session tells the wallet to continue; after an error it
        // must not.
        expect(url.searchParams.has("auth_session")).toBe(false);
        // The wallet's state and the issuer win over the extra parameters.
        expect(url.searchParams.get("state")).toBe("s");
        expect(url.searchParams.get("iss")).toBe(ISS);
    });

    it("adds the auth_session on success", () => {
        const url = new URL(
            walletReturnUrl(
                {
                    redirectUri: "https://wallet.example/cb",
                    authSession: "a-1",
                },
                ISS,
            ) as string,
        );
        expect(url.searchParams.get("auth_session")).toBe("a-1");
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
