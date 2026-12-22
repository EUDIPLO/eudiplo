import { resolve } from "node:path";
import { INestApplication } from "@nestjs/common";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import request from "supertest";
import { App } from "supertest/types";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import type { CredentialConfigCreate } from "../../src/issuer/configuration/credentials/dto/credential-config-create.dto.js";
import { issuerStateOf, readConfig, setupIssuanceTestApp } from "../utils.js";

const AUTHORIZE = "/issuers/root/authorize";
const REDIRECT_URI = "http://127.0.0.1:3000/callback";
const CODE_VERIFIER = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
const CODE_CHALLENGE = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";

/** Without iaeActions. */
const PLAIN = "par-plain";
const WEB = "par-web-step";
const PRESENTATION = "par-presentation-step";

/**
 * The steps of a credential configuration (`iaeActions`) run at the
 * interactive authorization endpoint only. The pushed authorization request
 * of the same server must not be a way around them.
 */
describe("Issuance - PAR does not skip interactive authorization", () => {
    let app: INestApplication<App>;
    let authToken: string;

    beforeAll(async () => {
        const ctx = await setupIssuanceTestApp({ exceptionFilter: true });
        app = ctx.app;
        authToken = ctx.authToken;
        await manage("/issuer/config", {
            walletAttestationRequired: false,
            dPopRequired: false,
            authorizationServers: [
                {
                    id: "eudiplo",
                    type: "built-in",
                    walletAttestationRequired: false,
                    requireDPoP: false,
                },
            ],
        }).expect(201);
        const base = readConfig<CredentialConfigCreate>(
            resolve(
                __dirname,
                "../fixtures/haip/issuance/credentials/pid-no-key.json",
            ),
        );
        for (const [id, iaeActions] of [
            [PLAIN, undefined],
            [
                WEB,
                [
                    {
                        type: "redirect_to_web",
                        url: "https://issuer.example.com/register",
                    },
                ],
            ],
            [
                PRESENTATION,
                [
                    {
                        type: "openid4vp_presentation",
                        presentationConfigId: "pid",
                    },
                ],
            ],
        ] as const)
            await manage("/issuer/credentials", {
                ...base,
                id,
                config: { ...base.config, scope: id },
                iaeActions,
            }).expect(201);
    });

    afterAll(async () => {
        await app?.close();
    });

    const post = (path: string, body: object = {}) =>
        request(app.getHttpServer()).post(path).trustLocalhost().send(body);
    const manage = (path: string, body: object) =>
        post(path, body).set("Authorization", `Bearer ${authToken}`);

    async function offer(...ids: string[]): Promise<string> {
        const created = await manage("/issuer/offer", {
            response_type: "uri",
            flow: "authorization_code",
            credentialConfigurationIds: ids,
        }).expect(201);
        return issuerStateOf(created.body.uri)!;
    }

    const details = (...ids: string[]) => ({
        authorization_details: ids.map((id) => ({
            type: "openid_credential",
            credential_configuration_id: id,
        })),
    });

    /**
     * Pushes the request and, if it is accepted, runs the flow without any
     * step up to the credential of `id`. Returns the refusal, or whether the
     * credential was issued.
     */
    async function issueWithoutSteps(id: string, body: object) {
        const pushed = await post(`${AUTHORIZE}/par`, {
            response_type: "code",
            client_id: "test-wallet",
            redirect_uri: REDIRECT_URI,
            code_challenge: CODE_CHALLENGE,
            code_challenge_method: "S256",
            ...body,
        });
        if (pushed.status !== 201)
            return { status: pushed.status, refused: pushed.body };
        const authorized = await request(app.getHttpServer())
            .get(AUTHORIZE)
            .trustLocalhost()
            .redirects(0)
            .query({
                client_id: "test-wallet",
                request_uri: pushed.body.request_uri,
            })
            .expect(302);
        const token = await post(`${AUTHORIZE}/token`, {
            grant_type: "authorization_code",
            client_id: "test-wallet",
            code: new URL(authorized.headers.location).searchParams.get("code"),
            redirect_uri: REDIRECT_URI,
            code_verifier: CODE_VERIFIER,
        }).expect(200);
        const nonce = await post("/issuers/root/vci/nonce").expect(200);
        const key = await generateKeyPair("ES256", { extractable: true });
        const proof = await new SignJWT({ nonce: nonce.body.c_nonce })
            .setProtectedHeader({
                alg: "ES256",
                typ: "openid4vci-proof+jwt",
                jwk: await exportJWK(key.publicKey),
            })
            .setAudience("http://localhost:3000/issuers/root")
            .setIssuedAt()
            .sign(key.privateKey);
        const issued = await post("/issuers/root/vci/credential", {
            credential_configuration_id: id,
            proofs: { jwt: [proof] },
        }).set("Authorization", `Bearer ${token.body.access_token}`);
        return { issued: issued.body.credentials?.length === 1 };
    }

    const refused = (id: string) => ({
        status: 400,
        refused: {
            error: "invalid_request",
            error_description: `Interactive authorization is required for: ${id}`,
        },
    });

    describe.each([WEB, PRESENTATION])("%s", (id) => {
        test("is refused with the issuer_state of its offer", async () => {
            expect(
                await issueWithoutSteps(id, { issuer_state: await offer(id) }),
            ).toMatchObject(refused(id));
        });

        test.each([
            ["scope", { scope: id }],
            ["authorization_details", details(id)],
        ])("is refused without an offer, by %s", async (_name, body) => {
            expect(await issueWithoutSteps(id, body)).toMatchObject(
                refused(id),
            );
        });
    });

    test("an offer with and without steps is refused unless the request leaves the steps out", async () => {
        const issuer_state = await offer(PLAIN, WEB);
        expect(await issueWithoutSteps(PLAIN, { issuer_state })).toMatchObject(
            refused(WEB),
        );
        expect(
            await issueWithoutSteps(PLAIN, {
                issuer_state,
                ...details(PLAIN, WEB),
            }),
        ).toMatchObject(refused(WEB));
        // The refused requests did not use up the offer.
        expect(
            await issueWithoutSteps(PLAIN, { issuer_state, ...details(PLAIN) }),
        ).toEqual({ issued: true });
    });

    test("a refused request leaves the offer to the interactive endpoint", async () => {
        const issuer_state = await offer(PRESENTATION);
        expect(
            await issueWithoutSteps(PRESENTATION, { issuer_state }),
        ).toMatchObject(refused(PRESENTATION));
        const started = await post(`${AUTHORIZE}/interactive`, {
            response_type: "code",
            client_id: "test-wallet",
            interaction_types_supported: "openid4vp_presentation",
            code_challenge: CODE_CHALLENGE,
            code_challenge_method: "S256",
            issuer_state,
        });
        expect(started.body).toMatchObject({
            status: "require_interaction",
            type: "openid4vp_presentation",
        });
    });

    test("a configuration without steps is issued without an offer", async () => {
        expect(await issueWithoutSteps(PLAIN, { scope: PLAIN })).toEqual({
            issued: true,
        });
    });
});
