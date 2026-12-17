import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { join, resolve } from "node:path";
import { INestApplication } from "@nestjs/common";
import {
    Openid4vpAuthorizationRequest,
    Openid4vpClient,
} from "@openid4vc/openid4vp";
import { StatusList } from "@owf/token-status-list";
import { base64url, importPKCS8, SignJWT } from "jose";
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
import {
    callbacks,
    createPresentationRequest,
    createTestFetch,
    encryptVpToken,
    preparePresentation,
    readConfig,
    setupPresentationTestApp,
} from "../utils.js";

type Signer = Awaited<ReturnType<typeof generateSelfSignedCertificate>>;

/**
 * Outcome of a credential valid for 30 days without status information: a
 * PID needs it (ARF Annex 2 VCR_01, VCR_01b), the others are left to the
 * relying party's policy (VCR_14) and accepted.
 */
const WITHOUT_STATUS: Record<
    string,
    { http: number; session: string; failureCode?: string }
> = {
    "http://uri.etsi.org/19602/SvcType/PID/Issuance": {
        http: 400,
        session: "failed",
        failureCode: "verification_error",
    },
    "http://uri.etsi.org/19602/SvcType/EAA/Issuance": {
        http: 200,
        session: "completed",
    },
    "http://uri.etsi.org/19602/SvcType/PubEAA/Issuance": {
        http: 200,
        session: "completed",
    },
};

/** The app and presentation config of a test that trusts a mocked trust list. */
type TrustListPresentation = {
    app: INestApplication<App>;
    authToken: string;
    client: Openid4vpClient;
    requestId: string;
    issuer: Signer;
};

/**
 * Start the app with a PID presentation config whose credential must be
 * issued under the trust list that `trustListJwt` builds and signs with the
 * list signer it is given.
 */
async function setupTrustListPresentation(
    issuer: Signer,
    trustListJwt: (listSigner: Signer) => Promise<string>,
): Promise<TrustListPresentation> {
    const { app, authToken, host } = await setupPresentationTestApp();
    const client = new Openid4vpClient({
        callbacks: {
            ...callbacks,
            fetch: createTestFetch(app, () => host),
        },
    });

    const listSigner = await generateSelfSignedCertificate();
    const trustListPath = `/trust-list-${randomUUID()}`;
    nock("http://localhost:8787")
        .persist()
        .get(trustListPath)
        .reply(200, await trustListJwt(listSigner), {
            "Content-Type": "application/jwt",
        });

    const requestId = `trust-list-presentation-${randomUUID()}`;
    const config = readConfig<PresentationConfigCreateDto>(
        join(resolve(__dirname, "../fixtures"), "haip/presentation/pid.json"),
    );
    config.id = requestId;
    config.dcql_query.credentials[0].trusted_authorities = [
        {
            type: "etsi_tl",
            values: [
                {
                    url: `http://localhost:8787${trustListPath}`,
                    verifierX509Der: listSigner.certificate.toString("base64"),
                },
            ],
        },
    ] as never;
    delete (config as { webhookEndpointId?: string }).webhookEndpointId;
    await request(app.getHttpServer())
        .post("/verifier/config")
        .trustLocalhost()
        .set("Authorization", `Bearer ${authToken}`)
        .send(config)
        .expect(201);

    return { app, authToken, client, requestId, issuer };
}

/** Status list JWT for `uri` in which every status is valid. */
async function statusListJwt(signer: Signer, uri: string) {
    const key = await importPKCS8(
        "-----BEGIN PRIVATE KEY-----\n" +
            Buffer.from(
                await globalThis.crypto.subtle.exportKey(
                    "pkcs8",
                    signer.privateKey,
                ),
            ).toString("base64") +
            "\n-----END PRIVATE KEY-----",
        "ES256",
    );
    const list = new StatusList(new Array(16).fill(0), 1);
    return new SignJWT({
        sub: uri,
        status_list: {
            bits: 1,
            lst: base64url.encode(list.compressStatusListToBytes()),
        },
    })
        .setProtectedHeader({
            alg: "ES256",
            typ: "statuslist+jwt",
            x5c: [signer.certificate.toString("base64")],
        })
        .setIssuedAt()
        .setExpirationTime("1h")
        .sign(key);
}

/**
 * Present a credential of the issuer whose status names a status list
 * served signed by `statusListSigner`, and return the session and whether
 * the list was fetched. `status` gives the credential's `status` claim for
 * the list's URI; `extra` is passed on to {@link preparePresentation}.
 */
async function presentWithStatusListSignedBy(
    { app, authToken, client, requestId, issuer }: TrustListPresentation,
    statusListSigner: Signer,
    status: (uri: string) => unknown = (uri) => ({
        status_list: { idx: 3, uri },
    }),
    extra: Parameters<typeof preparePresentation>[7] = {},
) {
    const statusListPath = `/status-list-${randomUUID()}`;
    const statusListUri = `http://localhost:8787${statusListPath}`;
    const statusListServer = nock("http://localhost:8787")
        .get(statusListPath)
        .reply(200, await statusListJwt(statusListSigner, statusListUri), {
            "Content-Type": "application/statuslist+jwt",
        });

    const res = await createPresentationRequest(app, authToken, {
        response_type: ResponseType.URI,
        requestId,
    });
    const authRequest = client.parseOpenid4vpAuthorizationRequest({
        authorizationRequest: res.body.uri,
    });
    const resolved = await client.resolveOpenid4vpAuthorizationRequest({
        authorizationRequestPayload: authRequest.params,
        responseMode: { type: "direct_post" },
    });

    const vpToken = await preparePresentation(
        {
            iat: Math.floor(Date.now() / 1000),
            aud: resolved.authorizationRequestPayload.client_id as string,
            nonce: resolved.authorizationRequestPayload.nonce,
        },
        issuer.privateKey,
        [issuer.certificate.toString("base64")],
        {
            createEntry: async () => ({
                status: status(statusListUri),
            }),
        } as unknown as StatusListService,
        "pid",
        undefined,
        undefined,
        extra,
    );
    const authorizationResponse =
        await client.createOpenid4vpAuthorizationResponse({
            authorizationRequestPayload: authRequest.params,
            authorizationResponsePayload: {
                response: await encryptVpToken(vpToken, "pid", resolved),
            },
            ...callbacks,
        });
    const submitRes = await client.submitOpenid4vpAuthorizationResponse({
        authorizationResponsePayload:
            authorizationResponse.authorizationResponsePayload,
        authorizationRequestPayload:
            resolved.authorizationRequestPayload as Openid4vpAuthorizationRequest,
    });

    const session = await request(app.getHttpServer())
        .get(`/session/${res.body.session}`)
        .trustLocalhost()
        .set("Authorization", `Bearer ${authToken}`)
        .expect(200);
    return {
        status: submitRes.response.status,
        session: session.body,
        statusListFetched: statusListServer.isDone(),
    };
}

/**
 * Status checks of credentials whose issuer is trusted through a trust list.
 * The status list of a presented credential must be signed under the
 * revocation service of the issuer's trusted entity. An issuer listed without
 * a revocation service must sign it under the certificate it is listed with:
 * any other signer could serve a list in which a revoked credential is valid.
 * Issuers listed as PID, EAA and Pub-EAA providers (ETSI TS 119 602 Annex
 * D and H) are all trusted.
 */
describe.each([
    "http://uri.etsi.org/19602/SvcType/PID/Issuance",
    "http://uri.etsi.org/19602/SvcType/EAA/Issuance",
    "http://uri.etsi.org/19602/SvcType/PubEAA/Issuance",
])(
    "Presentation - status checks of an issuer listed as %s without revocation service",
    (issuanceServiceType) => {
        let presentation: TrustListPresentation;

        beforeAll(async () => {
            // An external trust list naming the issuer with an issuance service
            // and no revocation service.
            const issuer = await generateSelfSignedCertificate();
            presentation = await setupTrustListPresentation(
                issuer,
                (listSigner) =>
                    createMockTrustListJwt(listSigner, issuer.certificate, {
                        serviceTypeIdentifier: issuanceServiceType,
                    }),
            );
        });

        afterEach(() => {
            nock.abortPendingRequests();
        });

        afterAll(async () => {
            nock.cleanAll();
            await presentation?.app.close();
        });

        test("accepts a status list signed with the issuer's certificate", async () => {
            const { status, session, statusListFetched } =
                await presentWithStatusListSignedBy(
                    presentation,
                    presentation.issuer,
                );

            expect(status).toBe(200);
            expect(session.status).toBe("completed");
            expect(statusListFetched).toBe(true);
        });

        test("rejects a status list signed by another key", async () => {
            const attacker = await generateSelfSignedCertificate();

            const { status, session } = await presentWithStatusListSignedBy(
                presentation,
                attacker,
            );

            expect(status).toBe(400);
            expect(session.status).toBe("failed");
            expect(session.failureCode).toBe("trust_chain_not_trusted");
        });

        // RP_WS_SM_Revocation_005a_UF of the RP conformance suite.
        test.each<[string, (uri: string) => unknown]>([
            ["no idx", (uri) => ({ status_list: { uri } })],
            ["no uri", () => ({ status_list: { idx: 3 } })],
            ["a negative idx", (uri) => ({ status_list: { idx: -1, uri } })],
            ["a string idx", (uri) => ({ status_list: { idx: "3", uri } })],
            [
                "a uri that is not a URI",
                () => ({ status_list: { idx: 3, uri: "not a uri" } }),
            ],
            // Not malformed, but strict mode cannot check it either.
            [
                "only another status mechanism",
                () => ({ other_mechanism: { id: "x" } }),
            ],
        ])(
            "rejects a status reference with %s without fetching the status list",
            async (_, status) => {
                const {
                    status: httpStatus,
                    session,
                    statusListFetched,
                } = await presentWithStatusListSignedBy(
                    presentation,
                    presentation.issuer,
                    status,
                );

                expect(httpStatus).toBe(400);
                expect(session.status).toBe("failed");
                // 9.x failed some of these too, but on the fetch, without a
                // structured failure.
                expect(session.failureCode).toBe("verification_error");
                expect(statusListFetched).toBe(false);
            },
        );

        // RP_WS_SM_Revocation_008a_UF of the RP conformance suite.
        test("checks a credential valid for 30 days without status information", async () => {
            const now = Math.floor(Date.now() / 1000);

            const { status, session } = await presentWithStatusListSignedBy(
                presentation,
                presentation.issuer,
                undefined,
                {
                    withStatus: false,
                    claims: { iat: now, exp: now + 30 * 24 * 3600 },
                },
            );

            expect({
                http: status,
                session: session.status,
                ...(session.failureCode
                    ? { failureCode: session.failureCode }
                    : {}),
            }).toEqual(WITHOUT_STATUS[issuanceServiceType]);
        });
    },
);

/**
 * Status checks against a trust list whose entities list several services
 * (ETSI TS 119 602): the issuer's entity is a PID provider and a wallet
 * provider, a second entity lists the same issuer as PID provider with its
 * own revocation service, and a third lists it as EAA provider. The status
 * list of a PID must be signed under a `PID/Revocation` service of an entity
 * that lists the issuer as PID provider.
 */
describe("Presentation - status checks against a trust list with several services per entity", () => {
    const SVC = "http://uri.etsi.org/19602/SvcType";
    let presentation: TrustListPresentation;
    let pidRevocation: Signer;
    let walletRevocation: Signer;
    let secondPidRevocation: Signer;
    let eaaRevocation: Signer;

    beforeAll(async () => {
        const issuer = await generateSelfSignedCertificate();
        const walletProvider = await generateSelfSignedCertificate();
        pidRevocation = await generateSelfSignedCertificate();
        walletRevocation = await generateSelfSignedCertificate();
        secondPidRevocation = await generateSelfSignedCertificate();
        eaaRevocation = await generateSelfSignedCertificate();
        presentation = await setupTrustListPresentation(issuer, (listSigner) =>
            createMockTrustListJwt(listSigner, walletProvider.certificate, {
                serviceTypeIdentifier: `${SVC}/WalletSolution`,
                revocationCertificates: [walletRevocation.certificate],
                services: [
                    {
                        serviceTypeIdentifier: `${SVC}/PID/Issuance`,
                        certificate: issuer.certificate,
                    },
                    {
                        serviceTypeIdentifier: `${SVC}/PID/Revocation`,
                        certificate: pidRevocation.certificate,
                    },
                ],
                entities: [
                    [
                        {
                            serviceTypeIdentifier: `${SVC}/PID/Issuance`,
                            certificate: issuer.certificate,
                        },
                        {
                            serviceTypeIdentifier: `${SVC}/PID/Revocation`,
                            certificate: secondPidRevocation.certificate,
                        },
                    ],
                    [
                        {
                            serviceTypeIdentifier: `${SVC}/EAA/Issuance`,
                            certificate: issuer.certificate,
                        },
                        {
                            serviceTypeIdentifier: `${SVC}/EAA/Revocation`,
                            certificate: eaaRevocation.certificate,
                        },
                    ],
                ],
            }),
        );
    });

    afterEach(() => {
        nock.abortPendingRequests();
    });

    afterAll(async () => {
        nock.cleanAll();
        await presentation?.app.close();
    });

    test("accepts a status list signed under the entity's PID/Revocation service", async () => {
        const { status, session, statusListFetched } =
            await presentWithStatusListSignedBy(presentation, pidRevocation);

        expect(status).toBe(200);
        expect(session.status).toBe("completed");
        expect(statusListFetched).toBe(true);
    });

    test("accepts a status list signed under the PID/Revocation service of a second entity listing the issuer as PID provider", async () => {
        const { status, session, statusListFetched } =
            await presentWithStatusListSignedBy(
                presentation,
                secondPidRevocation,
            );

        expect(status).toBe(200);
        expect(session.status).toBe("completed");
        expect(statusListFetched).toBe(true);
    });

    test.each<[string, () => Signer]>([
        [
            "the entity's WalletSolution/Revocation service",
            () => walletRevocation,
        ],
        [
            "the EAA/Revocation service of an entity listing the issuer as EAA provider",
            () => eaaRevocation,
        ],
        [
            "the issuance certificate, while PID/Revocation services are listed",
            () => presentation.issuer,
        ],
    ])("rejects a status list signed under %s", async (_, signer) => {
        const { status, session, statusListFetched } =
            await presentWithStatusListSignedBy(presentation, signer());

        expect(status).toBe(400);
        expect(session.status).toBe("failed");
        expect(session.failureCode).toBe("trust_chain_not_trusted");
        expect(statusListFetched).toBe(true);
    });
});
