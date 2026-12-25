import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TokenPayload } from "../../auth/token.decorator.js";
import { ResponseType } from "../oid4vp/dto/presentation-request.dto.js";
import { VerifierOfferController } from "./verifier-offer.controller.js";

const client = {
    entity: { id: "tenant" },
    roles: [],
    client: { clientId: "shop" },
    subject: "shop",
} as unknown as TokenPayload;
const user = { ...client, subject: "alice" } as TokenPayload;

describe("VerifierOfferController", () => {
    const createRequest = vi.fn();
    const createOffer = vi.fn();
    const recordSafely = vi.fn();
    const json = vi.fn();
    const res = { status: () => ({ json }) };
    const controller = new VerifierOfferController(
        { createRequest } as never,
        { createOffer } as never,
        {} as never,
        { recordSafely } as never,
    );
    const request = (token: TokenPayload, response_type: ResponseType) =>
        controller.getOffer(
            res as never,
            {
                response_type,
                requestId: "age-check",
                reference: "case-42",
            } as never,
            token,
            { requestId: "trace" },
        );

    beforeEach(() => {
        vi.resetAllMocks();
        createRequest.mockResolvedValue({ session: "session" });
        createOffer.mockResolvedValue({ session: "session" });
    });

    it.each([
        ["OpenID4VP", ResponseType.URI, createRequest, 5],
        ["ISO 18013-7", ResponseType.ISO_18013_7, createOffer, 3],
    ])(
        "names the user of a request over %s in the audit log",
        async (_name, type, create, position) => {
            await request(user, type);

            expect(create.mock.calls[0][position]).toEqual({
                type: "user",
                clientId: "shop",
            });
            expect(recordSafely).toHaveBeenCalledExactlyOnceWith({
                tenantId: "tenant",
                actionType: "presentation_requested",
                actor: { type: "user", id: "alice", display: "shop" },
                after: {
                    sessionId: "session",
                    presentationConfigId: "age-check",
                },
                requestMeta: { requestId: "trace" },
            });
            expect(json).toHaveBeenCalledOnce();
        },
    );

    it("leaves the request of a client to the event register", async () => {
        await request(client, ResponseType.URI);

        expect(createRequest.mock.calls[0].at(-1)).toEqual({
            type: "client",
            clientId: "shop",
        });
        expect(recordSafely).not.toHaveBeenCalled();
    });

    it("audits no request that failed", async () => {
        createRequest.mockRejectedValue(new Error("register down"));

        await expect(request(user, ResponseType.URI)).rejects.toThrow(
            "register down",
        );
        expect(recordSafely).not.toHaveBeenCalled();
    });
});
