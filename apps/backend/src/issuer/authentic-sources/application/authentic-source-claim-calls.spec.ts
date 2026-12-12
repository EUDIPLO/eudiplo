import { describe, expect, it, vi } from "vitest";
import { SubjectBindingRejected } from "../../configuration/credentials/domain/subject-binding.js";
import type { AuthenticSourceConfig } from "../../configuration/issuance/schemas/authentic-source.schema.js";
import { AuthenticSourceNotAuthorized } from "../domain/authentic-source-authorization.js";
import { AuthenticSourceClaimCalls } from "./authentic-source-claim-calls.js";

const NOW = new Date("2026-06-01T10:00:00Z");

const source = (
    overrides: Partial<AuthenticSourceConfig> = {},
): AuthenticSourceConfig =>
    ({
        type: "etsi-119478",
        id: "registry",
        issuer: "https://as.example",
        authorizationEndpoint: "https://as.example/authorize",
        tokenEndpoint: "https://as.example/token",
        jwksUri: "https://as.example/jwks",
        retrieveEndpoint: "https://asip.example/retrieve",
        verifyEndpoint: "https://asip.example/verify",
        clientId: "eudiplo",
        keyChainId: "kc",
        holderBinding: {
            credentialQueryId: "pid",
            fields: [{ presented: ["family_name"], source: ["family_name"] }],
            onMismatch: "reject",
            onIncomplete: "defer",
        },
        attributes: [
            {
                path: ["town"],
                attributeIdentifier: "urn:example:town",
                member: "value",
            },
        ],
        ...overrides,
    }) as AuthenticSourceConfig;

const session = (familyName: string) =>
    ({
        id: "s-1",
        tenantId: "t-1",
        credentials: [{ id: "pid", values: [{ family_name: familyName }] }],
    }) as never;

function setup(
    config: AuthenticSourceConfig,
    holder: Record<string, unknown> | undefined = { family_name: "Rossi" },
    authorized = true,
) {
    const token = {
        accessToken: "at",
        dpopPrivateJwk: {},
        dpopPublicJwk: {},
        holder,
    };
    const authorizations = {
        findAuthorized: vi.fn(async () =>
            authorized
                ? {
                      id: "a-1",
                      tenantId: "t-1",
                      sessionId: "s-1",
                      sourceId: "registry",
                      token,
                      expiresAt: NOW,
                  }
                : undefined,
        ),
        updateToken: vi.fn(async () => {}),
    };
    const client = {
        retrieve: vi.fn(async () => ({
            body: {
                attributes: [
                    {
                        attributeIdentifier: "urn:example:town",
                        attributeValue: { value: "Turin" },
                    },
                ],
                provider: { legalName: "Registry" },
                authenticSource: { legalName: "Municipality" },
            },
            raw: { any: "answer" },
            token: { ...token, dpopNonce: "n-2" },
        })),
        verify: vi.fn(async () => ({
            body: {
                attributeVerificationResults: [
                    {
                        attributeIdentifier: "urn:example:town",
                        attributeVerificationResult:
                            "http://uri.etsi.org/19478/VerificationResult/Match",
                    },
                ],
                provider: { legalName: "Registry" },
            },
            raw: {},
            token,
        })),
    };
    const events = {
        record: vi.fn(async () => {}),
        recordQuietly: vi.fn(async () => {}),
        keyedDigest: vi.fn(async (_t: string, v: string) => `keyed:${v}`),
    };
    const calls = new AuthenticSourceClaimCalls(
        { find: async () => config },
        authorizations as never,
        client as never,
        events as never,
        () => NOW,
    );
    return { calls, client, events, authorizations };
}

const query = (familyName = "Rossi") => ({
    session: session(familyName),
    credentialConfigurationId: "citizen",
    paths: [["town"]],
});

describe("AuthenticSourceClaimCalls", () => {
    it("retrieves the mapped attributes with the session's token once the holder binding matches", async () => {
        const { calls, client, events, authorizations } = setup(source());
        const answer = await calls.query(
            { type: "etsi-119478", id: "registry" },
            query(),
        );
        expect(answer).toEqual({
            status: "answered",
            values: new Map([['["town"]', "Turin"]]),
            retrievedAt: NOW,
            session: "s-1",
            raw: { any: "answer" },
            attestedBy: {
                provider: "Registry",
                authenticSource: "Municipality",
            },
        });
        expect(client.retrieve).toHaveBeenCalledWith(
            expect.anything(),
            expect.anything(),
            ["urn:example:town"],
        );
        // The new DPoP nonce is kept for the next call.
        expect(authorizations.updateToken).toHaveBeenCalledWith(
            "a-1",
            expect.objectContaining({ dpopNonce: "n-2" }),
        );
        const [event] = events.record.mock.calls[0] as unknown as [
            Record<string, any>,
        ];
        expect(event).toMatchObject({
            type: "subject_binding.checked",
            outcome: "success",
            details: {
                stage: "authentic_source",
                authenticSourceId: "registry",
                action: "issue",
            },
        });
        expect(JSON.stringify(event)).not.toContain("Rossi");
    });

    it("refuses when the person who signed in is not the wallet holder", async () => {
        const { calls, client, events } = setup(source());
        await expect(
            calls.query(
                { type: "etsi-119478", id: "registry" },
                query("Bianchi"),
            ),
        ).rejects.toBeInstanceOf(SubjectBindingRejected);
        expect(client.retrieve).not.toHaveBeenCalled();
        expect(events.recordQuietly).toHaveBeenCalledWith(
            expect.objectContaining({ outcome: "failure" }),
        );
    });

    it("refuses by default when the session holds no presented credential", async () => {
        const { calls, client } = setup(
            source({
                holderBinding: {
                    credentialQueryId: "pid",
                    fields: [
                        { presented: ["family_name"], source: ["family_name"] },
                    ],
                },
            }),
        );
        await expect(
            calls.query(
                { type: "etsi-119478", id: "registry" },
                {
                    ...query(),
                    session: {
                        id: "s-1",
                        tenantId: "t-1",
                        credentials: [],
                    } as never,
                },
            ),
        ).rejects.toBeInstanceOf(SubjectBindingRejected);
        expect(client.retrieve).not.toHaveBeenCalled();
    });

    it("holds the request when the holder binding is incomplete and its action is defer", async () => {
        const { calls, client } = setup(source(), {});
        await expect(
            calls.query({ type: "etsi-119478", id: "registry" }, query()),
        ).resolves.toEqual({ status: "held" });
        expect(client.retrieve).not.toHaveBeenCalled();
    });

    it("counts a session without authorization as unavailable", async () => {
        const { calls } = setup(source(), undefined, false);
        await expect(
            calls.query({ type: "etsi-119478", id: "registry" }, query()),
        ).rejects.toBeInstanceOf(AuthenticSourceNotAuthorized);
    });

    it("verifies through I2 once the holder binding matches", async () => {
        const { calls, events } = setup(source());
        const answer = await calls.verify(
            "registry",
            { session: session("Rossi"), credentialConfigurationId: "citizen" },
            [
                {
                    attributeIdentifier: "urn:example:town",
                    attributeValue: { value: "Turin" },
                },
            ],
        );
        expect(answer).toMatchObject({
            status: "answered",
            results: [
                {
                    attributeIdentifier: "urn:example:town",
                    attributeVerificationResult:
                        "http://uri.etsi.org/19478/VerificationResult/Match",
                },
            ],
            attestedBy: { provider: "Registry" },
        });
        expect(events.record).toHaveBeenCalledWith(
            expect.objectContaining({
                type: "subject_binding.checked",
                details: expect.objectContaining({
                    outcome: "match",
                    action: "issue",
                }),
            }),
        );
    });
});
