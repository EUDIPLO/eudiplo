import { randomUUID } from "node:crypto";
import { INestApplication } from "@nestjs/common";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import nock from "nock";
import request from "supertest";
import { App } from "supertest/types";
import {
    afterAll,
    beforeAll,
    beforeEach,
    describe,
    expect,
    test,
} from "vitest";
import { setupIssuanceTestApp } from "../utils.js";

const ISSUER = "http://localhost:3000/issuers/root";
const EXTERNAL_AS = "http://mock-external-as:8080/realms/corp";
const PROVIDER = "http://mock-attribute-provider:8080";
const OFFERED = "pid-no-key";
/** Enabled, and its attribute provider answers for any user of the server. */
const OTHER = "membership";

/**
 * An external authorization server knows the offer only by its issuer_state.
 * EUDIPLO itself has to keep its tokens within the offer.
 */
describe("Issuance - tokens of an external authorization server", () => {
    let app: INestApplication<App>;
    let authToken: string;
    let serverKey: Awaited<ReturnType<typeof generateKeyPair>>;
    let providerCalls: number;

    const post = (path: string, body: object = {}) =>
        request(app.getHttpServer()).post(path).trustLocalhost().send(body);
    const manage = (path: string, body: object) =>
        post(path, body).set("Authorization", `Bearer ${authToken}`);

    beforeAll(async () => {
        const ctx = await setupIssuanceTestApp({ exceptionFilter: true });
        app = ctx.app;
        authToken = ctx.authToken;
        serverKey = await generateKeyPair("ES256", { extractable: true });
        await manage("/issuer/config", {
            walletAttestationRequired: false,
            dPopRequired: false,
            authorizationServers: [
                {
                    id: "corporate-idp",
                    type: "external",
                    issuer: EXTERNAL_AS,
                    sessionBinding: {
                        method: "access_token_claim",
                        claim: "issuer_state",
                    },
                },
                { id: "eudiplo", type: "built-in" },
                // Tokens of a shared issuer resolve to its first entry.
                {
                    id: "corporate-idp-2",
                    type: "external",
                    issuer: EXTERNAL_AS,
                    sessionBinding: {
                        method: "access_token_claim",
                        claim: "issuer_state",
                    },
                },
            ],
        }).expect(201);
        await manage("/issuer/attribute-providers", {
            id: "members",
            name: "members",
            url: PROVIDER,
            auth: { type: "none" },
        }).expect(201);
        await manage("/issuer/credentials", {
            id: OTHER,
            description: "Membership",
            config: {
                format: "dc+sd-jwt",
                scope: OTHER,
                display: [{ name: "Membership", locale: "en-US" }],
            },
            vct: "urn:example:membership",
            keyBinding: true,
            statusManagement: false,
            attributeProviderId: "members",
            fields: [{ path: ["member"], type: "string", mandatory: true }],
        }).expect(201);
    });

    beforeEach(async () => {
        nock.cleanAll();
        providerCalls = 0;
        nock(EXTERNAL_AS)
            .get("/.well-known/openid-configuration")
            .reply(200, metadata())
            .get("/certs")
            .reply(200, {
                keys: [
                    {
                        ...(await exportJWK(serverKey.publicKey)),
                        kid: "as-key",
                        alg: "ES256",
                        use: "sig",
                    },
                ],
            })
            .persist();
        nock("http://mock-external-as:8080")
            .get("/.well-known/oauth-authorization-server/realms/corp")
            .reply(200, metadata())
            .persist();
        nock(PROVIDER)
            .post("/")
            .reply(200, () => {
                providerCalls++;
                return { [OTHER]: { member: "yes" } };
            })
            .persist();
    });

    afterAll(async () => {
        nock.cleanAll();
        await app?.close();
    });

    function metadata() {
        return {
            issuer: EXTERNAL_AS,
            authorization_endpoint: `${EXTERNAL_AS}/auth`,
            token_endpoint: `${EXTERNAL_AS}/token`,
            jwks_uri: `${EXTERNAL_AS}/certs`,
            response_types_supported: ["code"],
        };
    }

    /** Creates an offer and returns the issuer_state in it. */
    async function offer(
        credentialConfigurationIds: string[],
        authorization_server?: string,
    ): Promise<string> {
        const { body: created } = await manage("/issuer/offer", {
            response_type: "uri",
            flow: "authorization_code",
            credentialConfigurationIds,
            authorization_server,
            credentialClaims: {
                [OFFERED]: {
                    type: "inline",
                    claims: {
                        given_name: "OFFERED",
                        family_name: "HOLDER",
                        age_birth_year: 1964,
                        age_in_years: 61,
                        birthdate: "1964-08-12",
                        issuing_authority: "DE",
                        issuing_country: "DE",
                        nationalities: ["DE"],
                        source_document_type: "id_card",
                    },
                },
            },
        }).expect(201);
        return new URL(created.uri).searchParams
            .get("credential_offer_uri")!
            .split("/")
            .at(-1)!;
    }

    /** Requests a credential with a token as the external server issues it. */
    async function requestCredential(
        configurationId: string,
        issuer_state: string,
        claims: object = {},
    ) {
        const accessToken = await new SignJWT({ issuer_state, ...claims })
            .setProtectedHeader({
                alg: "ES256",
                typ: "at+jwt",
                kid: "as-key",
            })
            .setIssuer(EXTERNAL_AS)
            .setSubject("employee")
            .setAudience(ISSUER)
            .setIssuedAt()
            .setExpirationTime("5m")
            .setJti(randomUUID())
            .sign(serverKey.privateKey);
        const nonce = await post("/issuers/root/vci/nonce").expect(200);
        const key = await generateKeyPair("ES256", { extractable: true });
        const proof = await new SignJWT({ nonce: nonce.body.c_nonce })
            .setProtectedHeader({
                alg: "ES256",
                typ: "openid4vci-proof+jwt",
                jwk: await exportJWK(key.publicKey),
            })
            .setAudience(ISSUER)
            .setIssuedAt()
            .sign(key.privateKey);
        const { status, body } = await post("/issuers/root/vci/credential", {
            credential_configuration_id: configurationId,
            proofs: { jwt: [proof] },
        }).set("Authorization", `Bearer ${accessToken}`);
        return { status, body };
    }

    const issued = {
        status: 200,
        body: { credentials: [{ credential: expect.any(String) }] },
    };

    test("a token without authorization_details gets the offered credential only", async () => {
        const issuerState = await offer([OFFERED]);
        expect(await requestCredential(OTHER, issuerState)).toMatchObject({
            status: 400,
            body: { error: "invalid_credential_request" },
        });
        // An empty list names nothing either.
        expect(
            await requestCredential(OTHER, issuerState, {
                authorization_details: [],
            }),
        ).toMatchObject({
            status: 400,
            body: { error: "invalid_credential_request" },
        });
        expect(providerCalls).toBe(0);
        expect(await requestCredential(OFFERED, issuerState)).toMatchObject(
            issued,
        );
    });

    test("a token without authorization_details may choose among the offered credentials", async () => {
        const issuerState = await offer([OFFERED, OTHER]);
        expect(await requestCredential(OTHER, issuerState)).toMatchObject(
            issued,
        );
        expect(providerCalls).toBe(1);
    });

    test.each(["corporate-idp", "corporate-idp-2"])(
        "an offer that names the external server %s is redeemed with its token",
        async (id) => {
            const issuerState = await offer([OFFERED], id);
            expect(await requestCredential(OFFERED, issuerState)).toMatchObject(
                issued,
            );
        },
    );

    test("an offer that names another server is not", async () => {
        const issuerState = await offer([OFFERED], "eudiplo");
        expect(await requestCredential(OFFERED, issuerState)).toMatchObject({
            status: 400,
            body: { error: "credential_request_denied" },
        });
    });
});
