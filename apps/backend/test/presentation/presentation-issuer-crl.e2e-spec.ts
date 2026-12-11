import "reflect-metadata";
import { createHash, randomUUID } from "node:crypto";
import { join, resolve } from "node:path";
import { INestApplication } from "@nestjs/common";
import {
    Openid4vpAuthorizationRequest,
    Openid4vpClient,
} from "@openid4vc/openid4vp";
import * as x509 from "@peculiar/x509";
import nock from "nock";
import request from "supertest";
import { App } from "supertest/types";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";
import { StatusListService } from "../../src/issuer/status-list/status-list.service.js";
import { ResponseType } from "../../src/verifier/oid4vp/dto/presentation-request.dto.js";
import { PresentationConfigCreateDto } from "../../src/verifier/presentations/dto/presentation-config-create.dto.js";
import {
    createMockTrustListJwt,
    generateSelfSignedCertificate,
} from "../issuance/attestation-trust-helpers.js";
import { currentPeriod } from "../trust/attestation-certificate-periods.fixture.js";
import {
    chainCa,
    type IssuedCertificate,
} from "../trust/certificate-chain.fixture.js";
import {
    callbacks,
    createPresentationRequest,
    createTestFetch,
    encryptVpToken,
    prepareMdocPresentation,
    preparePresentation,
    readConfig,
    setupPresentationTestApp,
} from "../utils.js";

const algorithm = { name: "ECDSA", namedCurve: "P-256", hash: "SHA-256" };

/** Host of the mocked CRL distribution points. */
const CRL_HOST = "http://localhost:8787";

/** A signing certificate below `issuer` naming `crlUrl` as its CRL distribution point. */
async function signerWithCrl(
    issuer: IssuedCertificate,
    subject: string,
    crlUrl: string,
): Promise<IssuedCertificate> {
    const keys = (await crypto.subtle.generateKey(algorithm, true, [
        "sign",
        "verify",
    ])) as CryptoKeyPair;
    const cert = await x509.X509CertificateGenerator.create(
        {
            serialNumber: randomUUID().replaceAll("-", "").slice(0, 16),
            subject,
            issuer: issuer.cert.subject,
            ...currentPeriod(),
            publicKey: keys.publicKey,
            signingKey: issuer.keys.privateKey,
            signingAlgorithm: algorithm,
            extensions: [
                new x509.BasicConstraintsExtension(false, undefined, true),
                new x509.KeyUsagesExtension(
                    x509.KeyUsageFlags.digitalSignature,
                    true,
                ),
                new x509.CRLDistributionPointsExtension([crlUrl]),
            ],
        },
        globalThis.crypto,
    );
    return { cert, keys };
}

/** A current CRL of `issuer` that revokes `revoked`, DER encoded. */
async function crlOf(
    issuer: IssuedCertificate,
    revoked: IssuedCertificate[],
): Promise<Buffer> {
    const crl = await x509.X509CrlGenerator.create(
        {
            issuer: issuer.cert.subject,
            thisUpdate: new Date(Date.now() - 1_000),
            nextUpdate: new Date(Date.now() + 3_600_000),
            entries: revoked.map(({ cert }) => ({
                serialNumber: cert.serialNumber,
                revocationDate: new Date(Date.now() - 1_000),
                reason: x509.X509CrlReason.keyCompromise,
            })),
            signingAlgorithm: algorithm,
            signingKey: issuer.keys.privateKey,
        },
        globalThis.crypto,
    );
    return Buffer.from(crl.rawData);
}

type Format = "dc+sd-jwt" | "mso_mdoc";
type Mode = "strict" | "best_effort";

/** SHA-256 of the verifier's EC encryption key, for the mDOC session transcript. */
function jwkThumbprint(jwks?: {
    keys?: Array<Record<string, string>>;
}): Uint8Array | undefined {
    const key = jwks?.keys?.find((k) => k.use === "enc") ?? jwks?.keys?.[0];
    if (key?.kty !== "EC") return undefined;
    return new Uint8Array(
        createHash("sha256")
            .update(
                JSON.stringify({
                    crv: key.crv,
                    kty: key.kty,
                    x: key.x,
                    y: key.y,
                }),
            )
            .digest(),
    );
}

const b64 = ({ cert }: IssuedCertificate) =>
    Buffer.from(cert.rawData).toString("base64");

/**
 * CRLs of a presented credential's issuer chain: an external trust list
 * lists a CA as EAA issuer, and the signing certificate below it names a
 * CRL distribution point served with nock.
 */
describe("Presentation - CRL of the issuer's certificate path", () => {
    let app: INestApplication<App>;
    let authToken: string;
    let host: string;
    let client: Openid4vpClient;
    let anchor: IssuedCertificate;
    const run = randomUUID();
    const fixtures: Record<Format, string> = {
        "dc+sd-jwt": "haip/presentation/pid.json",
        mso_mdoc: "haip/presentation/pid-mdoc-no-hook.json",
    };
    const requestId = (format: Format, mode: Mode) =>
        `issuer-crl-${format === "dc+sd-jwt" ? "sd-jwt" : "mdoc"}-${mode}-${run}`;

    beforeAll(async () => {
        const ctx = await setupPresentationTestApp();
        app = ctx.app;
        authToken = ctx.authToken;
        host = ctx.host;
        client = new Openid4vpClient({
            callbacks: {
                ...callbacks,
                fetch: createTestFetch(app, () => host),
            },
        });

        anchor = await chainCa("C=DE, CN=CRL-PP CA");
        const listSigner = await generateSelfSignedCertificate();
        const trustListPath = `/trust-list-${randomUUID()}`;
        nock(CRL_HOST)
            .persist()
            .get(trustListPath)
            .reply(
                200,
                await createMockTrustListJwt(listSigner, anchor.cert, {
                    serviceTypeIdentifier:
                        "http://uri.etsi.org/19602/SvcType/EAA/Issuance",
                }),
                { "Content-Type": "application/jwt" },
            );

        for (const format of Object.keys(fixtures) as Format[]) {
            for (const mode of ["strict", "best_effort"] as Mode[]) {
                const config = readConfig<PresentationConfigCreateDto>(
                    join(resolve(__dirname, "../fixtures"), fixtures[format]),
                );
                config.id = requestId(format, mode);
                // strict is the default; set best_effort only.
                if (mode === "best_effort") {
                    (config as { statusCheckMode?: Mode }).statusCheckMode =
                        mode;
                }
                config.dcql_query.credentials[0].trusted_authorities = [
                    {
                        type: "etsi_tl",
                        values: [
                            {
                                url: `${CRL_HOST}${trustListPath}`,
                                verifierX509Der:
                                    listSigner.certificate.toString("base64"),
                            },
                        ],
                    },
                ] as never;
                delete (config as { webhookEndpointId?: string })
                    .webhookEndpointId;
                await request(app.getHttpServer())
                    .post("/verifier/config")
                    .trustLocalhost()
                    .set("Authorization", `Bearer ${authToken}`)
                    .send(config)
                    .expect(201);
            }
        }
    });

    afterEach(() => {
        nock.abortPendingRequests();
    });

    afterAll(async () => {
        nock.cleanAll();
        await app?.close();
    });

    /**
     * Present a credential signed by `signer` with `chain` (signing
     * certificate first) as `x5c` or `x5chain` to the configuration of
     * `mode`; the HTTP status and the session.
     */
    async function present(
        format: Format,
        mode: Mode,
        signer: IssuedCertificate,
        chain: IssuedCertificate[],
    ) {
        const res = await createPresentationRequest(app, authToken, {
            response_type: ResponseType.URI,
            requestId: requestId(format, mode),
        });
        const authRequest = client.parseOpenid4vpAuthorizationRequest({
            authorizationRequest: res.body.uri,
        });
        const resolved = await client.resolveOpenid4vpAuthorizationRequest({
            authorizationRequestPayload: authRequest.params,
            responseMode: { type: "direct_post" },
        });
        const payload = resolved.authorizationRequestPayload;
        const vpToken =
            format === "dc+sd-jwt"
                ? await preparePresentation(
                      {
                          iat: Math.floor(Date.now() / 1000),
                          aud: payload.client_id as string,
                          nonce: payload.nonce,
                      },
                      signer.keys.privateKey,
                      chain.map(b64),
                      {} as unknown as StatusListService,
                      "pid",
                      undefined,
                      undefined,
                      { withStatus: false },
                  )
                : await prepareMdocPresentation(
                      payload.nonce,
                      signer.keys.privateKey,
                      chain.map(({ cert }) => cert.toString("pem")),
                      payload.client_id!,
                      payload.response_uri as string,
                      payload.response_mode ?? "direct_post.jwt",
                      jwkThumbprint(payload.client_metadata?.jwks),
                      undefined,
                      ["given_name"],
                  );
        const authorizationResponse =
            await client.createOpenid4vpAuthorizationResponse({
                authorizationRequestPayload: authRequest.params,
                authorizationResponsePayload: {
                    response: await encryptVpToken(
                        vpToken,
                        format === "dc+sd-jwt" ? "pid" : "pid-mdoc",
                        resolved,
                    ),
                },
                ...callbacks,
            });
        const submitRes = await client.submitOpenid4vpAuthorizationResponse({
            authorizationResponsePayload:
                authorizationResponse.authorizationResponsePayload,
            authorizationRequestPayload:
                payload as Openid4vpAuthorizationRequest,
        });
        const session = await request(app.getHttpServer())
            .get(`/session/${res.body.session}`)
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .expect(200);
        return { status: submitRes.response.status, session: session.body };
    }

    /** A new CRL path, so no cached CRL or result of another test applies. */
    const crlPath = () => `/crl-${randomUUID()}.crl`;

    describe.each<Format>(["dc+sd-jwt", "mso_mdoc"])("%s", (format) => {
        test("accepts a signing certificate the CRL does not list", async () => {
            const path = crlPath();
            const signer = await signerWithCrl(
                anchor,
                "C=DE, CN=CRL-PP valid signer",
                `${CRL_HOST}${path}`,
            );
            const crl = nock(CRL_HOST)
                .get(path)
                .reply(200, await crlOf(anchor, []), {
                    "Content-Type": "application/pkix-crl",
                });

            const { status, session } = await present(
                format,
                "strict",
                signer,
                [signer],
            );

            expect(status).toBe(200);
            expect(session.status).toBe("completed");
            expect(crl.isDone()).toBe(true);
        });

        test("fails the session with certificate_revoked for a revoked signing certificate", async () => {
            const path = crlPath();
            const signer = await signerWithCrl(
                anchor,
                "C=DE, CN=CRL-PP revoked signer",
                `${CRL_HOST}${path}`,
            );
            nock(CRL_HOST)
                .get(path)
                .reply(200, await crlOf(anchor, [signer]), {
                    "Content-Type": "application/pkix-crl",
                });

            const { status, session } = await present(
                format,
                "strict",
                signer,
                [signer],
            );

            expect(status).toBe(400);
            expect(session.status).toBe("failed");
            expect(session.failureCode).toBe("certificate_revoked");
            expect(session.credentials ?? []).toEqual([]);
        });

        test("fails the session with trust_list_unavailable under strict when the CRL host is down", async () => {
            const path = crlPath();
            const signer = await signerWithCrl(
                anchor,
                "C=DE, CN=CRL-PP strict signer",
                `${CRL_HOST}${path}`,
            );
            const crl = nock(CRL_HOST)
                .get(path)
                .replyWithError({ code: "ECONNREFUSED", message: "down" });

            const { status, session } = await present(
                format,
                "strict",
                signer,
                [signer],
            );

            expect(status).toBe(400);
            expect(session.status).toBe("failed");
            expect(session.failureCode).toBe("trust_list_unavailable");
            // The CRL, not the trust list, was unavailable.
            expect(crl.isDone()).toBe(true);
        });

        test("accepts the presentation under best_effort when the CRL host is down", async () => {
            const path = crlPath();
            const signer = await signerWithCrl(
                anchor,
                "C=DE, CN=CRL-PP best-effort signer",
                `${CRL_HOST}${path}`,
            );
            const crl = nock(CRL_HOST)
                .get(path)
                .replyWithError({ code: "ECONNREFUSED", message: "down" });

            const { status, session } = await present(
                format,
                "best_effort",
                signer,
                [signer],
            );

            expect(status).toBe(200);
            expect(session.status).toBe("completed");
            expect(crl.isDone()).toBe(true);
        });
    });
});
