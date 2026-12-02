import type { CredentialOfferObject } from "@openid4vc/openid4vci";
import { describe, expect, it, vi } from "vitest";
import { SessionStatus } from "../../../../session/domain/session-state.js";
import { SessionNotUsable } from "../../../../session/domain/session-usability.js";
import type { SessionRepository } from "../../../../session/ports/session.repository.js";
import {
    CredentialOfferNotFound,
    RetrieveCredentialOffer,
} from "./retrieve-credential-offer.js";

const offer: CredentialOfferObject = {
    credential_issuer: "https://issuer.example/tenant-a",
    credential_configuration_ids: ["pid"],
};
function setup(allowMultipleConsumption = false) {
    const repository = {
        findCredentialOffer: vi
            .fn<SessionRepository["findCredentialOffer"]>()
            .mockResolvedValue({
                id: "session-a",
                offer,
                status: SessionStatus.Active,
            }),
        consumeCredentialOffer: vi
            .fn<SessionRepository["consumeCredentialOffer"]>()
            .mockResolvedValue(true),
    };
    return {
        repository,
        useCase: new RetrieveCredentialOffer(repository, {
            allowMultipleConsumption,
        }),
    };
}

describe("RetrieveCredentialOffer", () => {
    it("returns the offer only after tenant-scoped consumption succeeds", async () => {
        const { repository, useCase } = setup();
        await expect(
            useCase.execute("tenant-a", "wallet-nonce-a"),
        ).resolves.toEqual(offer);
        // Found by the wallet reference of the offer URI, consumed by its ID.
        expect(repository.findCredentialOffer).toHaveBeenCalledWith(
            "tenant-a",
            "wallet-nonce-a",
        );
        expect(repository.consumeCredentialOffer).toHaveBeenCalledWith(
            "tenant-a",
            "session-a",
        );
    });

    it.each([
        null,
        { id: "session-a", offer: null, status: SessionStatus.Active },
    ])("does not consume a missing offer: %j", async (value) => {
        const { repository, useCase } = setup();
        repository.findCredentialOffer.mockResolvedValue(value);
        await expect(
            useCase.execute("tenant-a", "session-a"),
        ).rejects.toBeInstanceOf(CredentialOfferNotFound);
        expect(repository.consumeCredentialOffer).not.toHaveBeenCalled();
    });

    it("does not return a stale read when another consumer won", async () => {
        const { repository, useCase } = setup();
        repository.consumeCredentialOffer.mockResolvedValue(false);
        await expect(
            useCase.execute("tenant-a", "session-a"),
        ).rejects.toBeInstanceOf(CredentialOfferNotFound);
    });

    it("preserves lookup error mapping and its diagnostic cause", async () => {
        const { repository, useCase } = setup();
        const cause = new Error("database unavailable");
        repository.findCredentialOffer.mockRejectedValue(cause);
        await expect(
            useCase.execute("tenant-a", "session-a"),
        ).rejects.toMatchObject({ name: "CredentialOfferNotFound", cause });
        expect(repository.consumeCredentialOffer).not.toHaveBeenCalled();
    });

    it("propagates write failures rather than misreporting successful consumption", async () => {
        const { repository, useCase } = setup();
        const cause = new Error("write failed");
        repository.consumeCredentialOffer.mockRejectedValue(cause);
        await expect(useCase.execute("tenant-a", "session-a")).rejects.toBe(
            cause,
        );
    });

    it.each([offer, null])(
        "does not mutate session state in multiple-consumption mode",
        async (value) => {
            const { repository, useCase } = setup(true);
            repository.findCredentialOffer.mockResolvedValue({
                offer: value,
                status: SessionStatus.Fetched,
            });
            await expect(
                useCase.execute("tenant-a", "session-a"),
            ).resolves.toEqual(value);
            expect(repository.consumeCredentialOffer).not.toHaveBeenCalled();
        },
    );

    it.each([
        [
            "past its lifetime",
            {
                status: SessionStatus.Active,
                expiresAt: new Date(Date.now() - 1),
            },
        ],
        ["marked expired", { status: SessionStatus.Expired }],
        ["completed", { status: SessionStatus.Completed }],
    ])("rejects an offer %s without consuming it", async (_case, values) => {
        const { repository, useCase } = setup();
        repository.findCredentialOffer.mockResolvedValue({
            offer,
            ...values,
        });
        await expect(
            useCase.execute("tenant-a", "session-a"),
        ).rejects.toBeInstanceOf(SessionNotUsable);
        expect(repository.consumeCredentialOffer).not.toHaveBeenCalled();
    });

    it("rejects an expired offer in multiple-consumption mode", async () => {
        const { repository, useCase } = setup(true);
        repository.findCredentialOffer.mockResolvedValue({
            offer,
            status: SessionStatus.Active,
            expiresAt: new Date(Date.now() - 1),
        });
        await expect(
            useCase.execute("tenant-a", "session-a"),
        ).rejects.toBeInstanceOf(SessionNotUsable);
    });

    it("returns an offer before it expires", async () => {
        const { repository, useCase } = setup();
        repository.findCredentialOffer.mockResolvedValue({
            offer,
            status: SessionStatus.Active,
            expiresAt: new Date(Date.now() + 60_000),
        });
        await expect(useCase.execute("tenant-a", "session-a")).resolves.toEqual(
            offer,
        );
    });

    it("refuses an offer that names a configuration disabled after it was created, without consuming it", async () => {
        const { repository } = setup();
        const disabledAmong = vi.fn().mockResolvedValue(["pid"]);
        const useCase = new RetrieveCredentialOffer(
            repository,
            { allowMultipleConsumption: false },
            { disabledAmong },
        );
        await expect(
            useCase.execute("tenant-a", "wallet-nonce-a"),
        ).rejects.toBeInstanceOf(CredentialOfferNotFound);
        expect(disabledAmong).toHaveBeenCalledWith("tenant-a", ["pid"]);
        expect(repository.consumeCredentialOffer).not.toHaveBeenCalled();
    });
});
