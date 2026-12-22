import { INestApplication } from "@nestjs/common";
import request from "supertest";
import { App } from "supertest/types";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { setupIssuanceTestApp } from "../utils.js";

const CONFIG_ID = "pid-no-key";
const PRE_AUTHORIZED = "urn:ietf:params:oauth:grant-type:pre-authorized_code";
const vp = { id: "pid-login", type: "oid4vp", presentationConfigId: "pid" };
const builtIn = { id: "issuer-built-in", type: "built-in" };

/** Only the built-in authorization server redeems pre-authorized codes. */
describe("Issuance - authorization server of pre-authorized offers", () => {
    let app: INestApplication<App>;
    let authToken: string;

    beforeAll(async () => {
        const ctx = await setupIssuanceTestApp({ exceptionFilter: true });
        app = ctx.app;
        authToken = ctx.authToken;
    });

    afterAll(async () => {
        await app?.close();
    });

    const configure = (authorizationServers: object[]) =>
        request(app.getHttpServer())
            .post("/issuer/config")
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .send({
                walletAttestationRequired: false,
                dPopRequired: false,
                authorizationServers,
                display: [{ name: "Issuer", locale: "en" }],
            })
            .expect(201);

    const offer = (authorization_server?: string) =>
        request(app.getHttpServer())
            .post("/issuer/offer")
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .send({
                response_type: "uri",
                credentialConfigurationIds: [CONFIG_ID],
                flow: "pre_authorized_code",
                authorization_server,
            });

    const redeem = async (offerUri: string) => {
        const byReference = new URL(offerUri).searchParams;
        const inline = byReference.get("credential_offer");
        const body = inline
            ? JSON.parse(inline)
            : (
                  await request(app.getHttpServer())
                      .get(
                          new URL(byReference.get("credential_offer_uri")!)
                              .pathname,
                      )
                      .trustLocalhost()
                      .expect(200)
              ).body;
        const grant = body.grants[PRE_AUTHORIZED];
        const token = await request(app.getHttpServer())
            .post("/issuers/root/authorize/token")
            .trustLocalhost()
            .type("form")
            .send({
                grant_type: PRE_AUTHORIZED,
                "pre-authorized_code": grant["pre-authorized_code"],
            });
        return { grant, token };
    };

    test("points to the built-in server when another is listed first", async () => {
        await configure([vp, builtIn]);

        const created = await offer().expect(201);
        const { grant, token } = await redeem(created.body.uri);

        expect(grant.authorization_server).toMatch(/\/issuers\/root$/);
        expect(token.status).toBe(200);
        expect(token.body.access_token).toBeDefined();
    });

    test("refuses an offer that names another server", async () => {
        await configure([vp, builtIn]);

        const refused = await offer(vp.id).expect(400);
        expect(refused.body.message).toContain(
            "cannot redeem pre-authorized codes",
        );
    });

    test("refuses offers and codes once the built-in server is disabled", async () => {
        await configure([vp, builtIn]);
        const created = await offer().expect(201);

        await configure([vp, { ...builtIn, enabled: false }]);

        const refused = await offer().expect(400);
        expect(refused.body.message).toContain("needs an enabled built-in");
        const { token } = await redeem(created.body.uri);
        expect(token.status).toBe(400);
        expect(token.body.error).toBe("unsupported_grant_type");

        for (const path of ["par", "interactive"]) {
            const response = await request(app.getHttpServer())
                .post(`/issuers/root/authorize/${path}`)
                .trustLocalhost()
                .type("form")
                .send({
                    response_type: "code",
                    client_id: "wallet",
                    interaction_types_supported: "redirect_to_web",
                });
            expect(response.body, path).toMatchObject({
                error: "invalid_request",
                error_description: expect.stringContaining(
                    "built-in authorization server is not enabled",
                ),
            });
        }
    });
});
