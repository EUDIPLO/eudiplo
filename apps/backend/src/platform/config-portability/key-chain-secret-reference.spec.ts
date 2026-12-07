import { describe, expect, it } from "vitest";
import {
    envSource,
    secretSourceOwners,
} from "../../../test/secrets/secret-test-sources.js";
import { SecretPolicy } from "../secrets/application/secret-policy.js";
import { SecretReferences } from "../secrets/application/secret-references.js";
import {
    DEFAULT_SECRET_RESOLVER_OPTIONS,
    SecretResolver,
} from "../secrets/application/secret-resolver.js";
import { keyChainPrivateKeys } from "./key-chain-secret-reference.js";

const secrets = new SecretReferences(
    new SecretResolver(
        SecretPolicy.empty([
            envSource({
                EUDIPLO_ACME__KEY_ROOT_D: "root-d-value",
                EUDIPLO_ACME__KEY_ACTIVE_D: "active-d-value",
                OPERATOR_D: "operator-d-value",
            }),
        ]),
        DEFAULT_SECRET_RESOLVER_OPTIONS,
    ),
);

const spec = (jwkD: string, activeD?: string) => ({
    id: "signing",
    usageType: "attestation",
    keySource: {
        type: "private-jwk",
        jwk: { kty: "EC", crv: "P-256", x: "x", y: "y", d: jwkD },
        ...(activeD === undefined
            ? {}
            : {
                  activeJwk: {
                      kty: "EC",
                      crv: "P-256",
                      x: "ax",
                      y: "ay",
                      d: activeD,
                  },
              }),
    },
});

describe("keyChainPrivateKeys", () => {
    it("reads the references in jwk.d and activeJwk.d into a copy", async () => {
        const input = spec(
            "${env:EUDIPLO_ACME__KEY_ROOT_D}",
            "${env:EUDIPLO_ACME__KEY_ACTIVE_D}",
        );
        const read = await keyChainPrivateKeys(
            secrets,
            "acme",
            "KeyChain",
            input,
        );
        expect(read).toEqual({
            spec: spec("root-d-value", "active-d-value"),
            refused: [],
        });
        // The input keeps its references.
        expect(input.keySource.jwk.d).toBe("${env:EUDIPLO_ACME__KEY_ROOT_D}");
    });

    it("leaves a written key as it is", async () => {
        expect(
            await keyChainPrivateKeys(
                secrets,
                "acme",
                "KeyChain",
                spec("literal-d", "literal-active-d"),
            ),
        ).toBeUndefined();
        const mixed = await keyChainPrivateKeys(
            secrets,
            "acme",
            "KeyChain",
            spec("literal-d", "${env:EUDIPLO_ACME__KEY_ACTIVE_D}"),
        );
        expect(mixed?.spec).toEqual(spec("literal-d", "active-d-value"));
        expect(mixed?.refused).toEqual([]);
    });

    it("is undefined for other kinds and for a key chain without a key d", async () => {
        expect(
            await keyChainPrivateKeys(
                secrets,
                "acme",
                "WebhookEndpoint",
                spec("${env:EUDIPLO_ACME__KEY_ROOT_D}"),
            ),
        ).toBeUndefined();
        expect(
            await keyChainPrivateKeys(secrets, "acme", "KeyChain", {
                keySource: { type: "regenerate" },
            }),
        ).toBeUndefined();
    });

    it("reports a refused reference by path, without the value, and keeps it", async () => {
        const read = await keyChainPrivateKeys(
            secrets,
            "acme",
            "KeyChain",
            spec("${env:OPERATOR_D}", "${env:EUDIPLO_ACME__KEY_ACTIVE_D}"),
        );
        expect(read?.spec).toEqual(spec("${env:OPERATOR_D}", "active-d-value"));
        expect(read?.refused).toEqual([
            {
                path: "/keySource/jwk/d",
                message: expect.stringMatching(
                    /^KeyChain \/keySource\/jwk\/d: \$\{env:OPERATOR_D\} is refused: a key chain's private key is kept among the tenant's keys: name a variable starting with EUDIPLO_ACME__KEY_/,
                ),
            },
        ]);
        expect(JSON.stringify(read?.refused)).not.toContain("operator-d-value");
    });

    it("reports a reference to the source of a secret of the tenant", async () => {
        // A secret cannot read the tenant's key variables today; the rule
        // holds for this field all the same.
        const tracked = new SecretReferences(
            new SecretResolver(
                SecretPolicy.empty([
                    envSource({ EUDIPLO_ACME__KEY_ROOT_D: "root-d-value" }),
                ]),
                DEFAULT_SECRET_RESOLVER_OPTIONS,
            ),
        );
        tracked.trackSources(
            secretSourceOwners({
                acme: { root: "${env:EUDIPLO_ACME__KEY_ROOT_D}" },
            }),
        );
        const read = await keyChainPrivateKeys(
            tracked,
            "acme",
            "KeyChain",
            spec("${env:EUDIPLO_ACME__KEY_ROOT_D}"),
        );
        expect(read?.refused).toEqual([
            {
                path: "/keySource/jwk/d",
                message: expect.stringContaining('{ "secretRef": "root" }'),
            },
        ]);
        expect(JSON.stringify(read)).not.toContain("root-d-value");
    });

    it("reports an unset variable and a malformed reference", async () => {
        const read = await keyChainPrivateKeys(
            secrets,
            "acme",
            "KeyChain",
            spec("${env:EUDIPLO_ACME__KEY_UNSET}", "${vault:kv}"),
        );
        expect(read?.refused.map(({ path }) => path)).toEqual([
            "/keySource/jwk/d",
            "/keySource/activeJwk/d",
        ]);
        expect(read?.refused[0].message).toMatch(/EUDIPLO_ACME__KEY_UNSET/);
        expect(read?.refused[1].message).toMatch(
            /^KeyChain \/keySource\/activeJwk\/d: a malformed vault reference/,
        );
    });
});
