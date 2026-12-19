import { NotFoundException } from "@nestjs/common";
import { describe, expect, it, vi } from "vitest";
import type { KeyChainEntity } from "../entities/key-chain.entity.js";
import type { KeyChainService } from "../key-chain.service.js";
import { KeyChainCrlService } from "./key-chain-crl.service.js";

function keyChain(rootCertificate = "ca-1"): KeyChainEntity {
    return { rootCertificate } as unknown as KeyChainEntity;
}

function fixture(
    entity: KeyChainEntity | Error = keyChain(),
    publishes = true,
) {
    const getEntity = vi.fn(async () => {
        if (entity instanceof Error) throw entity;
        return entity;
    });
    const createCrl = vi.fn(
        async (_keyChain: KeyChainEntity, crl: { crlNumber: bigint }) =>
            new TextEncoder().encode(`crl-${crl.crlNumber}`).buffer,
    );
    const service = new KeyChainCrlService({
        getEntity,
        publishesCrl: () => publishes,
        createCrl,
    } as unknown as KeyChainService);
    return { service, getEntity, createCrl };
}

const at = (iso: string) => new Date(iso);
const seconds = (iso: string) => BigInt(at(iso).getTime() / 1000);

describe("KeyChainCrlService", () => {
    it("issues the CRL at the start of the UTC day, valid for seven days, numbered by thisUpdate in seconds", async () => {
        const { service, createCrl } = fixture();
        const crl = await service.crl("t", "k", at("2026-12-18T10:17:03Z"));

        expect(createCrl).toHaveBeenCalledWith(expect.anything(), {
            thisUpdate: at("2026-12-18T00:00:00Z"),
            nextUpdate: at("2026-12-25T00:00:00Z"),
            crlNumber: seconds("2026-12-18T00:00:00Z"),
        });
        expect(crl.toString()).toBe(`crl-${seconds("2026-12-18T00:00:00Z")}`);
    });

    it("gives instances that sign at different times of a day the same CRL number", async () => {
        const a = fixture();
        const b = fixture();
        await a.service.crl("t", "k", at("2026-12-18T00:00:01Z"));
        await b.service.crl("t", "k", at("2026-12-18T23:59:59Z"));
        expect(a.createCrl.mock.calls[0][1].crlNumber).toBe(
            b.createCrl.mock.calls[0][1].crlNumber,
        );
    });

    it("serves the same CRL for the day, then signs a new one", async () => {
        const { service, createCrl } = fixture();
        const first = await service.crl("t", "k", at("2026-12-18T10:00:00Z"));
        expect(await service.crl("t", "k", at("2026-12-18T23:59:59Z"))).toBe(
            first,
        );
        expect(createCrl).toHaveBeenCalledOnce();

        const next = await service.crl("t", "k", at("2026-12-19T00:00:00Z"));
        expect(next).not.toEqual(first);
        expect(createCrl).toHaveBeenCalledTimes(2);
    });

    it("shares one signature between concurrent requests", async () => {
        const { service, createCrl } = fixture();
        const now = at("2026-12-18T10:00:00Z");
        const crls = await Promise.all(
            Array.from({ length: 5 }, () => service.crl("t", "k", now)),
        );
        expect(createCrl).toHaveBeenCalledOnce();
        expect(new Set(crls).size).toBe(1);
    });

    it("signs again after a failed signature", async () => {
        const { service, createCrl } = fixture();
        const now = at("2026-12-18T10:00:00Z");
        createCrl.mockRejectedValueOnce(new Error("KMS down"));
        await expect(service.crl("t", "k", now)).rejects.toThrow("KMS down");
        await service.crl("t", "k", now);
        expect(createCrl).toHaveBeenCalledTimes(2);
    });

    it("signs a new CRL when the CA certificate changed", async () => {
        const entity = keyChain();
        const { service, createCrl } = fixture(entity);
        await service.crl("t", "k", at("2026-12-18T10:00:00Z"));
        (entity as { rootCertificate: string }).rootCertificate = "ca-2";
        await service.crl("t", "k", at("2026-12-18T10:00:01Z"));
        expect(createCrl).toHaveBeenCalledTimes(2);
    });

    it("keeps the CRLs of key chains apart", async () => {
        const { service, createCrl } = fixture();
        const now = at("2026-12-18T10:00:00Z");
        await service.crl("t", "a", now);
        await service.crl("t", "b", now);
        await service.crl("u", "a", now);
        expect(createCrl).toHaveBeenCalledTimes(3);
    });

    it("answers 404 for an unknown key chain without signing", async () => {
        const { service, createCrl } = fixture(new NotFoundException());
        await expect(service.crl("t", "k")).rejects.toBeInstanceOf(
            NotFoundException,
        );
        expect(createCrl).not.toHaveBeenCalled();
    });

    it("answers 404 for a key chain whose CRL EUDIPLO does not publish, without signing", async () => {
        const { service, createCrl } = fixture(keyChain(), false);
        await expect(service.crl("t", "k")).rejects.toBeInstanceOf(
            NotFoundException,
        );
        expect(createCrl).not.toHaveBeenCalled();
    });

    it("passes on other lookup errors", async () => {
        const { service } = fixture(new Error("database down"));
        await expect(service.crl("t", "k")).rejects.toThrow("database down");
    });
});
