import { describe, expect, it, vi } from "vitest";
import { KeyChainSignedLifetimes } from "./application/key-chain-signed-lifetimes.js";
import { KeyUsage } from "./entities/key-chain.entity.js";
import { KeyRotationService } from "./key-rotation.service.js";
import { KeyUsageType } from "./types/key-usage-type.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const DAY = 24 * 60 * 60;

function setup(options: {
    createdDaysAgo: number;
    intervalDays: number;
    activeCertificateDaysLeft: number;
    newCertificateDays: number;
    lifetimeSeconds?: number;
}) {
    const now = Date.now();
    const keyChain = {
        id: "signing",
        tenantId: "acme",
        usageType: KeyUsageType.Attestation,
        rotationEnabled: true,
        rotationIntervalDays: options.intervalDays,
        createdAt: new Date(now - options.createdDaysAgo * DAY_MS),
    };
    const keyChainRepository = { find: vi.fn().mockResolvedValue([keyChain]) };
    const keyChainService = {
        rotate: vi.fn(),
        pruneRetiredKeys: vi.fn(),
        findByUsageType: vi.fn().mockResolvedValue(keyChain),
        activeCertificateEnd: () =>
            new Date(now + options.activeCertificateDaysLeft * DAY_MS),
        newSigningCertificateNotAfter: () =>
            new Date(now + options.newCertificateDays * DAY_MS),
    };
    const lifetimes = new KeyChainSignedLifetimes();
    const source = { longestLifetimeSeconds: vi.fn() };
    source.longestLifetimeSeconds.mockResolvedValue(options.lifetimeSeconds);
    lifetimes.register(source);
    const service = new KeyRotationService(
        keyChainRepository as never,
        keyChainService as never,
        lifetimes,
        { opened: Promise.resolve() } as never,
    );
    return { service, keyChainRepository, keyChainService, source };
}

describe("KeyRotationService", () => {
    it("checks at startup only once the tenants' KMS providers are imported", async () => {
        const keyChainRepository = { find: vi.fn().mockResolvedValue([]) };
        let open!: () => void;
        const opened = new Promise<void>((resolve) => {
            open = resolve;
        });
        const service = new KeyRotationService(
            keyChainRepository as never,
            { rotate: vi.fn() } as never,
            new KeyChainSignedLifetimes(),
            { opened } as never,
        );

        service.onApplicationBootstrap();
        await Promise.resolve();
        expect(keyChainRepository.find).not.toHaveBeenCalled();

        open();
        await vi.waitFor(() =>
            expect(keyChainRepository.find).toHaveBeenCalled(),
        );
    });

    it("only rotates signing key chains", async () => {
        const keyChainRepository = { find: vi.fn().mockResolvedValue([]) };
        const service = new KeyRotationService(
            keyChainRepository as never,
            { rotate: vi.fn() } as never,
            new KeyChainSignedLifetimes(),
            { opened: Promise.resolve() } as never,
        );

        await service.checkForRotation();

        expect(keyChainRepository.find).toHaveBeenCalledWith({
            where: { rotationEnabled: true, usage: KeyUsage.Sign },
        });
    });

    it("rotates once the interval has passed", async () => {
        const { service, keyChainService } = setup({
            createdDaysAgo: 91,
            intervalDays: 90,
            activeCertificateDaysLeft: 274,
            newCertificateDays: 365,
        });

        await service.checkForRotation();

        expect(keyChainService.rotate).toHaveBeenCalledWith("acme", "signing");
    });

    it("rotates before the interval when the certificate can no longer cover the longest credential lifetime", async () => {
        const { service, keyChainService, source } = setup({
            createdDaysAgo: 340,
            intervalDays: 400,
            activeCertificateDaysLeft: 25,
            newCertificateDays: 365,
            lifetimeSeconds: 30 * DAY,
        });

        await service.checkForRotation();

        expect(keyChainService.rotate).toHaveBeenCalledWith("acme", "signing");
        // The default attestation key chain also signs the configurations
        // that name no key chain.
        expect(source.longestLifetimeSeconds).toHaveBeenCalledWith({
            tenantId: "acme",
            id: "signing",
            isTenantDefault: true,
        });
    });

    it("does not rotate early when a new certificate could not cover the lifetime either", async () => {
        const { service, keyChainService } = setup({
            createdDaysAgo: 10,
            intervalDays: 90,
            activeCertificateDaysLeft: 20,
            newCertificateDays: 30,
            lifetimeSeconds: 365 * DAY,
        });

        await service.checkForRotation();

        expect(keyChainService.rotate).not.toHaveBeenCalled();
    });

    it("prunes the retired keys of every signing key chain, also when none is due", async () => {
        const { service, keyChainRepository, keyChainService } = setup({
            createdDaysAgo: 1,
            intervalDays: 90,
            activeCertificateDaysLeft: 364,
            newCertificateDays: 365,
        });

        await service.checkForRotation();

        expect(keyChainService.rotate).not.toHaveBeenCalled();
        expect(keyChainRepository.find).toHaveBeenCalledWith({
            where: { usage: KeyUsage.Sign },
        });
        expect(keyChainService.pruneRetiredKeys).toHaveBeenCalledWith(
            expect.objectContaining({ id: "signing" }),
            expect.any(Date),
        );
    });

    it("runs the check at startup without holding the startup up", async () => {
        const { service, keyChainService } = setup({
            createdDaysAgo: 10,
            intervalDays: 90,
            activeCertificateDaysLeft: 100,
            newCertificateDays: 365,
            lifetimeSeconds: 180 * DAY,
        });

        expect(service.onApplicationBootstrap()).toBeUndefined();

        await vi.waitFor(() =>
            expect(keyChainService.rotate).toHaveBeenCalledWith(
                "acme",
                "signing",
            ),
        );
    });
});
