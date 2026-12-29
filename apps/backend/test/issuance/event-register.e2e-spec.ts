import "reflect-metadata";
import { verifyEventExport } from "@eudiplo/config-format/event-register.js";
import { INestApplication } from "@nestjs/common";
import { clientAuthenticationAnonymous } from "@openid4vc/oauth2";
import { Openid4vciClient } from "@openid4vc/openid4vci";
import type { Jwk, JwsSignerJwk } from "@owf/jose";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import request from "supertest";
import { App } from "supertest/types";
import { DataSource } from "typeorm";
import { Agent, setGlobalDispatcher } from "undici";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { Role } from "../../src/auth/roles/role.enum.js";
import { RegisterEventEntity } from "../../src/event-register/entities/register-event.entity.js";
import { OtelCredentialMetrics } from "../../src/issuer/configuration/credentials/adapters/otel-credential-metrics.js";
import { DeferredTransactionStatus } from "../../src/issuer/issuance/oid4vci/domain/deferred-transaction-status.js";
import { DeferredTransactionEntity } from "../../src/issuer/issuance/oid4vci/entities/deferred-transaction.entity.js";
import {
    callbacks,
    clientToken,
    getSignJwsCallback,
    IssuanceTestContext,
    setupIssuanceTestApp,
} from "../utils.js";

// Read when the configuration module is imported.
vi.hoisted(() => {
    process.env.LOG_ENABLE_SESSION_LOGGER = "true";
    process.env.LOG_SESSION_STORE = "all";
});

setGlobalDispatcher(
    new Agent({
        connect: {
            rejectUnauthorized: false,
        },
    }),
);

const CONFIGURATION = "pid-no-key";

describe("Event register", () => {
    let app: INestApplication<App>;
    let authToken: string;
    let clientId: string;
    let ctx: IssuanceTestContext;

    beforeAll(async () => {
        ctx = await setupIssuanceTestApp({
            // tenant:admin turns keepIssuanceRecords off, so an issued session can be deleted.
            extraRoles: [Role.AuditRead, Role.Clients, Role.TenantAdmin],
        });
        app = ctx.app;
        authToken = ctx.authToken;
        clientId = ctx.clientId;
    });

    afterAll(async () => {
        await app?.close();
    });

    const api = () => request(app.getHttpServer());
    const authed = (path: string) =>
        api()
            .get(path)
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`);

    async function eventsOf(sessionId: string) {
        const response = await authed(`/events?sessionId=${sessionId}`).expect(
            200,
        );
        return response.body as {
            sequence: number;
            type: string;
            outcome: string;
            reason: string | null;
            reference: string | null;
            details: Record<string, unknown> | null;
        }[];
    }

    /**
     * Run the pre-authorized code flow up to the credential request. With
     * `badNonce`, the proof carries a nonce the issuer never issued. With
     * `tokenRefused`, the token endpoint is expected to refuse the request.
     */
    async function issue({ badNonce = false, tokenRefused = false } = {}) {
        const offer = await api()
            .post("/issuer/offer")
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .send({
                response_type: "uri",
                credentialConfigurationIds: [CONFIGURATION],
                flow: "pre_authorized_code",
                reference: "case-42",
            })
            .expect(201);
        const keyPair = await generateKeyPair("ES256", { extractable: true });
        const privateJwk = await exportJWK(keyPair.privateKey);
        const publicJwk = await exportJWK(keyPair.publicKey);
        const client = new Openid4vciClient({
            callbacks: {
                ...callbacks,
                clientAuthentication: clientAuthenticationAnonymous(),
                signJws: getSignJwsCallback([privateJwk as Jwk]),
            },
        });
        const credentialOffer = await client.resolveCredentialOffer(
            offer.body.uri,
        );
        const issuerMetadata = await client.resolveIssuerMetadata(
            credentialOffer.credential_issuer,
        );
        const token = client.retrievePreAuthorizedCodeAccessTokenFromOffer({
            credentialOffer,
            issuerMetadata,
        });
        if (tokenRefused) {
            await expect(token).rejects.toThrow();
            return { session: offer.body.session as string };
        }
        const { accessTokenResponse } = await token;
        const { c_nonce } = await client.requestNonce({ issuerMetadata });
        const { jwt } = await client.createCredentialRequestJwtProof({
            issuerMetadata,
            signer: {
                method: "jwk",
                alg: "ES256",
                publicJwk,
            } as JwsSignerJwk,
            clientId,
            issuedAt: new Date(),
            credentialConfigurationId: CONFIGURATION,
            nonce: badNonce ? "never-issued" : c_nonce,
        });
        const retrieve = client.retrieveCredentials({
            accessToken: accessTokenResponse.access_token,
            credentialConfigurationId: CONFIGURATION,
            issuerMetadata,
            proofs: { jwt: [jwt] },
        });
        if (badNonce) {
            await expect(retrieve).rejects.toThrow();
            return { session: offer.body.session as string };
        }
        const credentials = await retrieve;
        await client.sendNotification({
            issuerMetadata,
            notification: {
                notificationId: credentials.credentialResponse.notification_id!,
                event: "credential_accepted",
            },
            accessToken: accessTokenResponse.access_token,
        });
        return { session: offer.body.session as string };
    }

    /** `level stage: message` of each entry, without the session and tenant. */
    async function logOf(sessionId: string) {
        const response = await authed(`/session/${sessionId}/logs`).expect(200);
        return (
            response.body as { level: string; stage: string; message: string }[]
        ).map(({ level, stage, message }) =>
            `${level} ${stage}: ${message}`.replace(/ (for|in) .*/, ""),
        );
    }

    let completed: string;

    test("a completed issuance records its steps in order, without gaps", async () => {
        const count = vi.spyOn(
            app.get(OtelCredentialMetrics, { strict: false })["issued"],
            "add",
        );
        completed = (await issue()).session;
        // The metric listens to `credential.signed`.
        expect(count).toHaveBeenCalledWith(1, {
            tenant_id: "root",
            credential_configuration_id: CONFIGURATION,
            format: "dc+sd-jwt",
        });
        count.mockRestore();
        const events = await eventsOf(completed);
        expect(events.map((event) => event.type)).toEqual([
            "offer.created",
            "token.issued",
            "credential.requested",
            "credential.prepared",
            "credential.signed",
            "credential.delivered",
            "notification.received",
        ]);
        // Consecutive but for events without a session: allocating the
        // credential's status entry creates a status list here, whose first
        // token is recorded as `status_list.published` (#1766). No other
        // session issued meanwhile.
        const sequences = events.map((event) => event.sequence);
        const between = (
            await authed(
                `/events?afterSequence=${sequences[0] - 1}&limit=${sequences.at(-1)! - sequences[0] + 1}`,
            ).expect(200)
        ).body as {
            sequence: number;
            sessionId: string | null;
            type: string;
        }[];
        expect(between.map((event) => event.sequence)).toEqual(
            Array.from(
                { length: sequences.at(-1)! - sequences[0] + 1 },
                (_, index) => sequences[0] + index,
            ),
        );
        for (const event of between.filter(
            (event) => event.sessionId !== completed,
        )) {
            expect(event).toMatchObject({
                sessionId: null,
                type: "status_list.published",
            });
        }
        expect(events.every((event) => event.outcome === "success")).toBe(true);
        expect(events.every((event) => event.reference === "case-42")).toBe(
            true,
        );
        const prepared = events[3].details!;
        // Keyed: claims cannot be guessed from the register.
        expect(prepared.payloadDigest).toMatch(/^hmac-sha-256:[0-9a-f]{64}$/);
        expect(prepared.configurationDigest).toMatch(/^sha-256:[0-9a-f]{64}$/);
        const signed = events[4].details!;
        expect(signed).toMatchObject({
            credentialConfigurationId: CONFIGURATION,
            format: "dc+sd-jwt",
            algorithm: "ES256",
        });
        expect(events[5].details!.credentialDigests).toEqual([
            signed.credentialDigest,
        ]);
        expect(prepared.statusList).toMatchObject({
            uri: expect.stringContaining("/status-management/"),
            index: expect.any(Number),
        });
        // Claim values (defaults of the configuration) stay out of the register.
        expect(JSON.stringify(events)).not.toContain("KÖLN");
    });

    // Here because this suite turns session logs on.
    test("the frontend configuration reports which session logs are stored", async () => {
        const response = await request(app.getHttpServer())
            .get("/frontend-config")
            .set("Authorization", `Bearer ${authToken}`)
            .expect(200);

        expect(response.body.sessionLogStore).toBe("all");
    });

    test("the session log shows each step once", async () => {
        expect(await logOf(completed)).toEqual([
            "info offer: Credential offer created",
            "info token: Access token issued",
            "info initialization: [OID4VCI] Flow started",
            "info credential_creation: [OID4VCI] Issuing credential of type pid-no-key",
            "info completion: [OID4VCI] Flow completed",
            "info notification: Wallet notification received",
        ]);
    });

    test("a rejected issuance records the rejection with its reason", async () => {
        const { session } = await issue({ badNonce: true });
        const events = await eventsOf(session);
        expect(events.map((event) => event.type)).toEqual([
            "offer.created",
            "token.issued",
            "credential.requested",
            "issuance.rejected",
        ]);
        const rejected = events[3];
        expect(rejected.outcome).toBe("failure");
        expect(rejected.reason).toBe("The nonce of the key proof was refused");
        expect(rejected.details).toMatchObject({
            endpoint: "credential",
            error: "invalid_nonce",
        });
        // The session log has the description the wallet received.
        const errors = (await logOf(session)).filter((entry) =>
            entry.startsWith("error"),
        );
        expect(errors).toHaveLength(1);
        const { body } = await authed(`/session/${session}`).expect(200);
        const { body: entries } = await authed(
            `/session/${session}/logs`,
        ).expect(200);
        expect(entries.at(-1).detail.errorMessage).toBe(
            body.lastIssuanceError.message,
        );
        expect(body.lastIssuanceError.message).not.toBe(rejected.reason);
    });

    test("revoking the credential records the status change", async () => {
        const [prepared] = (await eventsOf(completed)).filter(
            (event) => event.type === "credential.prepared",
        );
        const statusList = prepared.details!.statusList as {
            uri: string;
            index: number;
        };
        const revoke = () =>
            api()
                .post("/session/revoke")
                .trustLocalhost()
                .set("Authorization", `Bearer ${authToken}`)
                .send({ sessionId: completed, status: 1 });
        await revoke().expect((response) =>
            expect(response.status).toBeLessThan(300),
        );
        const changes = (await eventsOf(completed)).filter(
            (event) => event.type === "credential.status_changed",
        );
        expect(changes).toHaveLength(1);
        expect(changes[0].details).toMatchObject({
            uri: statusList.uri,
            index: statusList.index,
            previousStatus: 0,
            status: 1,
        });
        // Revoked is final; a repeated revocation changes and records nothing.
        await revoke();
        expect(
            (await eventsOf(completed)).filter(
                (event) => event.type === "credential.status_changed",
            ),
        ).toHaveLength(1);
    });

    test("deleting the session leaves its events and the chain intact", async () => {
        const before = await eventsOf(completed);
        // An issuance session with status entries is kept by default.
        await api()
            .put("/session-config")
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .send({ keepIssuanceRecords: false })
            .expect(200);
        await api()
            .delete(`/session/${completed}`)
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .expect(204);
        await api()
            .delete("/session-config")
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .expect(204);
        expect(await eventsOf(completed)).toEqual(before);
        const verification = await authed("/events/verify").expect(200);
        expect(verification.body).toMatchObject({ valid: true });
    });

    const exported = () =>
        authed("/events/export")
            .buffer(true)
            .parse((res, done) => {
                let text = "";
                res.setEncoding("utf8");
                res.on("data", (chunk: string) => {
                    text += chunk;
                });
                res.on("end", () => done(null, text));
            })
            .expect(200);

    test("text of requests reaches the session log, not the register", async () => {
        const offer = await api()
            .post("/issuer/offer")
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .send({
                response_type: "uri",
                credentialConfigurationIds: [CONFIGURATION],
                flow: "pre_authorized_code",
            })
            .expect(201);
        const session = offer.body.session as string;
        const { body: stored } = await authed(`/session/${session}`).expect(
            200,
        );
        const { grants } = await new Openid4vciClient({
            callbacks: {
                ...callbacks,
                clientAuthentication: clientAuthenticationAnonymous(),
                signJws: getSignJwsCallback([]),
            },
        }).resolveCredentialOffer(offer.body.uri);
        const grantType =
            "urn:ietf:params:oauth:grant-type:pre-authorized_code";
        const { privateKey, publicKey } = await generateKeyPair("ES256");
        const jwk = await exportJWK(publicKey);
        const sign = (typ: string, claims: Record<string, unknown>) =>
            new SignJWT(claims)
                .setProtectedHeader({ alg: "ES256", typ, jwk })
                .setIssuedAt()
                .setJti(crypto.randomUUID())
                .sign(privateKey);
        const redeem = (headers: Record<string, string>) =>
            api()
                .post(`/issuers/${stored.tenantId}/authorize/token`)
                .trustLocalhost()
                .type("form")
                .set(headers)
                .send({
                    grant_type: grantType,
                    "pre-authorized_code":
                        grants?.[grantType]?.["pre-authorized_code"],
                })
                .expect((response) =>
                    expect([400, 401]).toContain(response.status),
                );
        await redeem({
            DPoP: await sign("dpop+jwt", {
                htm: "POST",
                htu: "https://marker-htu.example/token",
            }),
        });
        await redeem({
            "OAuth-Client-Attestation": await sign(
                "oauth-client-attestation+jwt",
                {
                    iss: "https://marker-iss.example",
                    sub: "marker-sub",
                    cnf: { jwk },
                },
            ),
            "OAuth-Client-Attestation-PoP": await sign(
                "oauth-client-attestation-pop+jwt",
                { iss: "marker-sub", aud: "https://marker-aud.example" },
            ),
        });
        const transactionId = crypto.randomUUID();
        await app
            .get(DataSource)
            .getRepository(DeferredTransactionEntity)
            .insert({
                transactionId,
                tenantId: stored.tenantId,
                sessionId: session,
                credentialConfigurationId: CONFIGURATION,
                holderCnf: null,
                status: DeferredTransactionStatus.Pending,
                expiresAt: new Date(Date.now() + 60_000),
            });
        await api()
            .post(`/issuer/deferred/${transactionId}/fail`)
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .send({ error: "marker-operator does not match" })
            .expect(200);

        const events = await eventsOf(session);
        expect(
            events
                .filter((event) => event.outcome === "failure")
                .map(({ type, reason }) => [type, reason]),
        ).toEqual([
            ["issuance.rejected", "The DPoP proof was refused"],
            [
                "wallet_attestation.checked",
                "The wallet attestation was refused",
            ],
            ["issuance.rejected", "The client authentication was refused"],
            ["deferred.failed", "The transaction was marked as failed"],
        ]);
        expect((await exported()).body).not.toContain("marker-");

        const log = (await logOf(session)).join("\n");
        expect(log).toContain("https://marker-iss.example");
        expect(log).toContain("marker-operator does not match");
    });

    test("the export verifies without EUDIPLO", async () => {
        const response = await exported();
        expect(response.headers["content-type"]).toContain("application/jsonl");
        const lines = (response.body as string).trim().split("\n");
        const result = await verifyEventExport(lines);
        expect(result.valid).toBe(true);
        expect(result.manifest?.count).toBe(lines.length - 1);
        const verification = await authed("/events/verify").expect(200);
        expect(result.manifest?.headHash).toBe(verification.body.headHash);
    });

    test("the API offers no way to change or delete events", async () => {
        const [event] = (await authed("/events?limit=1").expect(200)).body;
        for (const path of ["/events", `/events/${event.eventId}`]) {
            for (const method of ["delete", "put", "patch", "post"] as const)
                await api()
                    [method](path)
                    .trustLocalhost()
                    .set("Authorization", `Bearer ${authToken}`)
                    .send({ reason: "changed" })
                    .expect(404);
        }
    });

    test("a refused wallet attestation shows in the register and the session log", async () => {
        const { body: config } = await authed("/issuer/config").expect(200);
        const save = (walletAttestationRequired: boolean) =>
            api()
                .post("/issuer/config")
                .trustLocalhost()
                .set("Authorization", `Bearer ${authToken}`)
                .send({
                    ...config,
                    walletAttestationRequired,
                    // An entry's own value takes precedence.
                    authorizationServers: config.authorizationServers?.map(
                        (server: Record<string, unknown>) =>
                            server.type === "built-in"
                                ? { ...server, walletAttestationRequired }
                                : server,
                    ),
                })
                .expect(201);
        await save(true);
        const { session } = await issue({ tokenRefused: true }).finally(() =>
            save(false),
        );

        expect(
            (await eventsOf(session)).map(({ type, outcome }) => [
                type,
                outcome,
            ]),
        ).toEqual([
            ["offer.created", "success"],
            ["wallet_attestation.checked", "failure"],
            ["issuance.rejected", "failure"],
        ]);
        const reason = "Wallet attestation is required but not provided";
        expect(await logOf(session)).toEqual([
            "info offer: Credential offer created",
            `error wallet_attestation: Wallet attestation refused: ${reason}`,
            `error token: Token request refused: ${reason}`,
        ]);
    });

    test("rejects invalid queries", async () => {
        for (const query of [
            "from=2026-02-01T00:00:00Z&to=2026-01-01T00:00:00Z",
            "limit=1001",
            "type=unknown.type",
            "foo=1",
            "afterSequence=-1",
        ])
            await authed(`/events?${query}`).expect(400);
        await authed("/events/export?from=yesterday").expect(400);
    });

    test("needs audit:read", async () => {
        const token = await clientToken(app, authToken, "event-reader", [
            Role.IssuanceRead,
        ]);
        for (const path of ["/events", "/events/verify", "/events/export"])
            await api()
                .get(path)
                .trustLocalhost()
                .set("Authorization", `Bearer ${token}`)
                .expect(403);
    });

    test("changing a stored event breaks the chain verification", async () => {
        const repository = app
            .get(DataSource)
            .getRepository(RegisterEventEntity);
        const [{ tenantId }] = (await authed("/events?limit=1").expect(200))
            .body;
        const [first] = await repository.find({
            where: { tenantId },
            order: { sequence: "ASC" },
            take: 1,
        });
        await repository.update(
            { eventId: first.eventId },
            { reason: "tampered" },
        );
        const verification = await authed("/events/verify").expect(200);
        expect(verification.body).toMatchObject({
            valid: false,
            error: { sequence: first.sequence, problem: "hash_mismatch" },
        });
    });
});
