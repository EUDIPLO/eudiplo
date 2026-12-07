import { describe, expect, it } from "vitest";
import { resolveClientLocation } from "../src/services/client-url.js";
import { createComposeEnv } from "../src/services/compose-project.js";

const publicUrl = "https://eudiplo.example.com";

function envFor(clientUrl: string): string {
    return createComposeEnv({
        mode: "standard",
        publicUrl,
        client: resolveClientLocation(clientUrl, publicUrl),
    });
}

describe("resolveClientLocation", () => {
    it.each([
        "http://localhost:4200",
        "http://console.localhost:4200",
        "http://127.0.0.1:4200",
        "http://127.1.2.3:4200",
        "http://[::1]:4200",
    ])("keeps the Compose defaults for the loopback client %s", (clientUrl) => {
        const env = envFor(clientUrl);

        expect(env).not.toContain("API_BASE_URL");
        expect(env).not.toContain("CORS_ORIGINS");
        expect(env).not.toContain("CLIENT_BASE_HREF");
    });

    it("writes only the path for a loopback client under a path", () => {
        const env = envFor("http://localhost:4200/console");

        expect(env).toContain("CLIENT_BASE_HREF=/console/\n");
        expect(env).not.toContain("API_BASE_URL");
        expect(env).not.toContain("CORS_ORIGINS");
    });

    it("normalizes the path to single slashes with a trailing slash", () => {
        expect(
            resolveClientLocation("https://c.example.com//a//b", publicUrl),
        ).toEqual({
            url: "https://c.example.com/a/b/",
            baseHref: "/a/b/",
            origin: "https://c.example.com",
            loopback: false,
        });
    });

    it("stores a client URL without a path without its trailing slash", () => {
        expect(
            resolveClientLocation("https://c.example.com/", publicUrl).url,
        ).toBe("https://c.example.com");
    });

    it.each(["console.example.com", "ftp://console.example.com/"])(
        "refuses %s as not an absolute HTTP(S) URL",
        (clientUrl) => {
            expect(() => resolveClientLocation(clientUrl, publicUrl)).toThrow(
                "Web client URL must be an absolute HTTP(S) URL.",
            );
        },
    );

    it("refuses the backend's own address only for a URL the user gave", () => {
        expect(() =>
            resolveClientLocation(
                "http://localhost:4200",
                "http://localhost:4200",
            ),
        ).toThrow("cannot share the backend's address");
        expect(resolveClientLocation("http://localhost:4200").url).toBe(
            "http://localhost:4200",
        );
    });
});
