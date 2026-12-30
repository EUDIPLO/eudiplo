import { UnsecuredJWT } from "jose";
import { describe, expect, it, vi } from "vitest";
import type { CredentialVerificationContext } from "../domain/credential-verifier-format.js";
import { MdocCredentialVerifierFormat } from "./mdoc-credential-verifier-format.js";
import { SdJwtCredentialVerifierFormat } from "./sd-jwt-credential-verifier-format.js";

const presented = {
    given_name: "Erika",
    family_name: "Mustermann",
    birthdate: "1964-08-12",
};
const claim = (id: string) => ({ id, path: [id] });

function setup() {
    const info = vi.fn();
    const logger = { setContext: vi.fn(), debug: vi.fn(), warn: vi.fn(), info };
    const sdJwt = new SdJwtCredentialVerifierFormat(
        {
            verify: async () => ({
                payload: {
                    vct: "urn:pid",
                    cnf: { jwk: {} },
                    status: {},
                    ...presented,
                },
            }),
        } as any,
        logger as any,
    );
    const mdoc = new MdocCredentialVerifierFormat(
        {
            verify: async () => ({
                verified: true,
                docType: "pid",
                claims: presented,
            }),
        } as any,
        logger as any,
    );
    // The always disclosed part, for queries without claims.
    const credential = `${new UnsecuredJWT({ vct: "urn:pid", family_name: "Mustermann", cnf: { jwk: {} } }).encode()}~disclosure~`;
    const verify = async (
        format: "sdJwt" | "mdoc",
        context: Partial<CredentialVerificationContext>,
    ) => {
        const result = await { sdJwt, mdoc }[format].verify(credential, {
            credentialId: "pid",
            options: {},
            binding: { protocol: "openid4vp", sessionNonce: "nonce" },
            ...context,
        } as CredentialVerificationContext);
        if (!result.verified) throw new Error("expected a verified result");
        return result;
    };
    return { verify, info };
}

describe("dropUnrequestedClaims", () => {
    it.each(["sdJwt", "mdoc"] as const)(
        "returns every presented claim of %s without the opt-in",
        async (format) => {
            const { verify, info } = setup();
            const result = await verify(format, {
                claims: [claim("given_name")],
            });
            expect(result.claims).toMatchObject(presented);
            expect(info).not.toHaveBeenCalled();
        },
    );

    it.each([
        ["sdJwt", { vct: "urn:pid" }],
        ["mdoc", {}],
    ] as const)(
        "returns the requested claims of %s and logs only the names of the others",
        async (format, credentialClaims) => {
            const { verify, info } = setup();
            const result = await verify(format, {
                claims: [claim("given_name")],
                dropUnrequestedClaims: true,
            });
            expect(result.claims).toEqual({
                ...credentialClaims,
                given_name: "Erika",
            });
            expect(info).toHaveBeenCalledExactlyOnceWith(
                {
                    credentialId: "pid",
                    droppedClaims: ["family_name", "birthdate"],
                },
                expect.any(String),
            );
        },
    );

    it.each([
        ["sdJwt", { vct: "urn:pid" }],
        ["mdoc", {}],
    ] as const)(
        "returns the claims of the first satisfied claim set of %s",
        async (format, credentialClaims) => {
            const { verify } = setup();
            const result = await verify(format, {
                claimSets: [
                    [claim("email")],
                    [claim("birthdate")],
                    [claim("given_name")],
                ],
                dropUnrequestedClaims: true,
            });
            expect(result.claimSetSatisfied).toBe(true);
            expect(result.claims).toEqual({
                ...credentialClaims,
                birthdate: "1964-08-12",
            });
        },
    );

    it("still reports a requested claim that is missing", async () => {
        const { verify } = setup();
        for (const format of ["sdJwt", "mdoc"] as const) {
            const result = await verify(format, {
                claims: [claim("email")],
                dropUnrequestedClaims: true,
            });
            expect(result.missingClaims).toEqual(["email"]);
        }
    });

    it("returns the disclosed part of an mdoc that misses a requested element, which ISO 18013-7 accepts", async () => {
        const { verify } = setup();
        const result = await verify("mdoc", {
            claims: [claim("given_name"), claim("email")],
            dropUnrequestedClaims: true,
        });
        expect(result.claims).toEqual({ given_name: "Erika" });
        expect(result.missingClaims).toEqual(["email"]);
    });

    it("keeps what an SD-JWT VC always discloses, and no mdoc element, when the query has no claims", async () => {
        const { verify } = setup();
        const context = { dropUnrequestedClaims: true };
        expect((await verify("sdJwt", context)).claims).toEqual({
            vct: "urn:pid",
            family_name: "Mustermann",
        });
        expect((await verify("mdoc", context)).claims).toEqual({});
    });
});
