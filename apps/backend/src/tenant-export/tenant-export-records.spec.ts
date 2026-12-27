import { describe, expect, it } from "vitest";
import type { KeyChainEntity } from "../crypto/key/entities/key-chain.entity.js";
import type { StatusListEntity } from "../issuer/status-list/entities/status-list.entity.js";
import type { StatusMapping } from "../issuer/status-list/entities/status-mapping.entity.js";
import {
    BEARER_FIELDS,
    INTERNAL_FIELDS,
} from "../session/domain/session-read-view.js";
import type { Session } from "../session/entities/session.entity.js";
import { REDACTED_SECRET } from "../shared/utils/write-only-secrets.util.js";
import {
    certificateRecord,
    columnsWith,
    evidenceRecord,
    recordWith,
    SESSION_COLUMNS,
    STATUS_ENTRY_COLUMNS,
    STATUS_LIST_COLUMNS,
    sessionRecord,
    WEBHOOK_EVENT_COLUMNS,
} from "./tenant-export-records.js";

const EXPORTED_SESSION_COLUMNS = columnsWith(SESSION_COLUMNS, "export");
const statusListRecord = recordWith(STATUS_LIST_COLUMNS);

const privateJwk = {
    kty: "EC",
    crv: "P-256",
    x: "f83OJ3D2xF1Bg8vub9tLe1gHMzV76e8Tus9uPHvRVEU",
    y: "x_FEzRu9m36HLN_tue659LNpXW6pCyStikYjKIWI5a0",
    d: "jpsQnnGQmL-YBIffH1136cLQdN3XGhjqSjSSdc8T3xA",
    kid: "k1",
};

describe("tenant export records", () => {
    it("never exports codes, tokens, handles or the response encryption key of a session", () => {
        const session = {
            id: "s1",
            tenantId: "t1",
            status: "completed",
            authorization_code: "code-hash",
            refresh_token: "refresh-hash",
            request_uri: "urn:ietf:params:oauth:request_uri:abc",
            auth_queries: { state: "state", code_challenge: "challenge" },
            offer: { grants: { "pre-authorized_code": "secret-code" } },
            offerUrl: "openid-credential-offer://?pre-authorized_code=secret",
            responseEncryptionPrivateJwk: privateJwk,
            walletNonce: "wallet-nonce",
            responseCode: "response-code",
            requestUrl:
                "openid4vp://?request_uri=https://x/presentations/wallet-nonce/oid4vp",
            responseUri: "https://x/presentations/wallet-nonce/oid4vp",
            requestObject: "eyJrequest",
            vp_nonce: "vp-nonce",
            credentials: [{ id: "presented" }],
            parsedWebhook: {
                url: "https://example.com/hook",
                auth: { type: "apiKey", config: { value: "session-hook-key" } },
            },
            credentialPayload: {
                tx_code: "123456",
                credentialClaims: {
                    pid: {
                        type: "inline",
                        claims: { given_name: "Erika" },
                        webhook: {
                            url: "https://example.com",
                            auth: { type: "apiKey", config: { value: "key" } },
                        },
                    },
                },
            },
        } as unknown as Session;

        const record = sessionRecord(session);
        const text = JSON.stringify(record);

        for (const secret of [
            "code-hash",
            "refresh-hash",
            "request_uri:abc",
            "challenge",
            "secret-code",
            "wallet-nonce",
            "response-code",
            privateJwk.d,
            "presented",
            "eyJrequest",
            "vp-nonce",
            "123456",
            "session-hook-key",
        ])
            expect(text).not.toContain(secret);
        expect(record).toMatchObject({
            id: "s1",
            status: "completed",
            parsedWebhook: { auth: { config: { value: REDACTED_SECRET } } },
            credentialPayload: {
                credentialClaims: {
                    pid: {
                        claims: { given_name: "Erika" },
                        webhook: {
                            auth: { config: { value: REDACTED_SECRET } },
                        },
                    },
                },
            },
        });
    });

    it("exports a session whose claims were removed as stored, with null members", () => {
        const record = sessionRecord({
            id: "s1",
            tenantId: "t1",
            credentialPayload: null,
            subjectBindings: null,
        } as unknown as Session);

        expect(record.credentialPayload).toBeNull();
        expect(Object.keys(record).sort()).toEqual(
            [...EXPORTED_SESSION_COLUMNS].sort(),
        );
    });

    it("omits every field the session API hides from readers or from everyone", () => {
        expect(EXPORTED_SESSION_COLUMNS).not.toContain("credentials");
        for (const field of [...BEARER_FIELDS, ...INTERNAL_FIELDS])
            expect(SESSION_COLUMNS[field], field).toBe("omit");
    });

    it("puts presented credentials in the evidence record", () => {
        expect(
            evidenceRecord({
                id: "s1",
                credentials: [{ id: "q" }],
            } as unknown as Session),
        ).toEqual({ sessionId: "s1", credentials: [{ id: "q" }] });
    });

    it("exports public keys and certificates of a key chain, never a private member", () => {
        const record = certificateRecord({
            id: "kc",
            tenantId: "t1",
            usageType: "attestation",
            activeJwk: privateJwk,
            activeCertificate: "-----BEGIN CERTIFICATE-----",
            rootJwk: { ...privateJwk, kid: "root" },
            previousJwk: undefined,
            retiredKeys: [
                {
                    publicJwk: privateJwk,
                    certificate: "PEM",
                    retiredAt: "2026-01-01T00:00:00.000Z",
                    expiresAt: "2027-01-01T00:00:00.000Z",
                },
            ],
        } as unknown as KeyChainEntity);

        expect(JSON.stringify(record)).not.toContain(privateJwk.d);
        expect(record).toMatchObject({
            activePublicKey: {
                kty: "EC",
                crv: "P-256",
                x: privateJwk.x,
                y: privateJwk.y,
                kid: "k1",
            },
            rootPublicKey: { kid: "root" },
            previousPublicKey: null,
            activeCertificate: "-----BEGIN CERTIFICATE-----",
            retiredKeys: [{ certificate: "PEM", publicJwk: { kid: "k1" } }],
        });
        expect(record).not.toHaveProperty("activeJwk");
    });

    it("exports the status values and tokens of a status list, not its free indexes", () => {
        const record = statusListRecord({
            id: "l1",
            tenantId: "t1",
            elements: [0, 1],
            stack: [5, 3],
            allocationOrder: [4, 2],
            freeCount: 1,
            bits: 1,
            jwt: "eyJ…",
        } as unknown as StatusListEntity);

        expect(record).toMatchObject({ elements: [0, 1], jwt: "eyJ…" });
        expect(record).not.toHaveProperty("stack");
        expect(record).not.toHaveProperty("allocationOrder");
        expect(record).not.toHaveProperty("freeCount");
    });

    it("exports every status entry column and no relation", () => {
        const record = recordWith(STATUS_ENTRY_COLUMNS)({
            tenantId: "t1",
            statusListId: "l1",
            index: 4,
            statusList: { id: "l1" },
            tenant: { id: "t1" },
        } as unknown as StatusMapping);

        expect(Object.keys(record).sort()).toEqual(
            Object.keys(STATUS_ENTRY_COLUMNS).sort(),
        );
        expect(record).toMatchObject({
            statusListId: "l1",
            index: 4,
            reference: null,
        });
    });

    it("leaves out the inline webhook of a webhook event, which carries its API key", () => {
        const record = recordWith(WEBHOOK_EVENT_COLUMNS)({
            id: "e1",
            payload: { claims: { given_name: "Erika" } },
            inlineWebhook: { auth: { config: { value: "api-key" } } },
        });

        expect(record.payload).toEqual({ claims: { given_name: "Erika" } });
        expect(JSON.stringify(record)).not.toContain("api-key");
    });
});
