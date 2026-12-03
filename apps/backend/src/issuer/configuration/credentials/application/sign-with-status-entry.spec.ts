import { describe, expect, it, vi } from "vitest";
import { signWithStatusEntry } from "./sign-with-status-entry.js";

describe("signWithStatusEntry", () => {
    const session = { id: "session-1", tenantId: "tenant-1" };
    const entry = { uri: "https://issuer/status-management/list-1", idx: 4 };
    const release = () => ({
        releaseUnissuedEntries: vi.fn(async () => undefined),
    });

    it("reports the entry of a signed credential to the caller", async () => {
        const statusEntries = release();
        const issued: { uri: string; idx: number }[] = [];
        await expect(
            signWithStatusEntry(
                statusEntries,
                session,
                entry,
                issued,
                async () => "credential",
            ),
        ).resolves.toBe("credential");
        expect(issued).toEqual([entry]);
        expect(statusEntries.releaseUnissuedEntries).not.toHaveBeenCalled();
    });

    it("releases the entry when signing fails, and reports nothing", async () => {
        const statusEntries = release();
        const issued: { uri: string; idx: number }[] = [];
        const failure = new Error("signing failed");
        await expect(
            signWithStatusEntry(statusEntries, session, entry, issued, () =>
                Promise.reject(failure),
            ),
        ).rejects.toBe(failure);
        expect(
            statusEntries.releaseUnissuedEntries,
        ).toHaveBeenCalledExactlyOnceWith(session, [entry]);
        expect(issued).toEqual([]);
    });

    it("releases nothing for a credential without status", async () => {
        const statusEntries = release();
        await expect(
            signWithStatusEntry(statusEntries, session, undefined, [], () =>
                Promise.reject(new Error("signing failed")),
            ),
        ).rejects.toThrow("signing failed");
        expect(statusEntries.releaseUnissuedEntries).not.toHaveBeenCalled();
    });
});
