import { describe, expect, it } from "vitest";
import { reference } from "../../../../test/secrets/secret-test-sources.js";
import { secretIdentity } from "./secret-identity.js";

describe("secretIdentity", () => {
    it("names an env variable by its name", () => {
        expect(secretIdentity(reference("${env:ACME_TOKEN}"))).toBe(
            "env:ACME_TOKEN",
        );
    });

    it("names a Vault secret by mount, path and key, whatever its version", () => {
        const latest = secretIdentity(reference("${vault:kv/acme/shop#token}"));
        expect(latest).toBe("vault:kv/acme/shop#token");
        expect(secretIdentity(reference("${vault:kv/acme/shop#token@2}"))).toBe(
            latest,
        );
        expect(
            secretIdentity(reference("${vault:kv/acme/shop#other}")),
        ).not.toBe(latest);
    });
});
