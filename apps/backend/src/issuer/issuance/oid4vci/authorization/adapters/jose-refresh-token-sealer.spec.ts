import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { SealedRefreshGrant } from "../domain/sealed-refresh-grant.js";
import { JoseRefreshTokenSealer } from "./jose-refresh-token-sealer.js";

function sealerWithKey(key = randomBytes(32)) {
    return new JoseRefreshTokenSealer({
        name: "test",
        getKey: () => Promise.resolve(key),
    });
}

const grant: SealedRefreshGrant = {
    v: 1,
    gid: "8f9b0c3e-8a51-4d2f-9a0e-6f0f3c2d1b7a",
    jti: "token-1",
    tid: "tenant-a",
    srv: "built-in",
    exp: 1_900_000_000,
    cfg: ["pid"],
    claims: { pid: { given_name: "Erika" } },
};

describe("JoseRefreshTokenSealer", () => {
    it("opens what it sealed for the same tenant", async () => {
        const sealer = sealerWithKey();

        const token = await sealer.seal(grant);

        expect(token.split(".")).toHaveLength(5);
        expect(token).not.toContain("Erika");
        await expect(sealer.open("tenant-a", token)).resolves.toEqual(grant);
    });

    it("does not open a token for another tenant", async () => {
        const sealer = sealerWithKey();

        const token = await sealer.seal(grant);

        await expect(sealer.open("tenant-b", token)).resolves.toBeUndefined();
    });

    it("does not open a token sealed under another key", async () => {
        const token = await sealerWithKey().seal(grant);

        await expect(
            sealerWithKey().open("tenant-a", token),
        ).resolves.toBeUndefined();
    });

    it("does not open a changed token", async () => {
        const sealer = sealerWithKey();
        const parts = (await sealer.seal(grant)).split(".");
        const ciphertext = Buffer.from(parts[3], "base64url");
        ciphertext[0] ^= 1;
        parts[3] = ciphertext.toString("base64url");

        await expect(
            sealer.open("tenant-a", parts.join(".")),
        ).resolves.toBeUndefined();
    });

    it("does not open opaque tokens or other JWEs", async () => {
        const sealer = sealerWithKey();

        await expect(
            sealer.open("tenant-a", randomBytes(32).toString("base64url")),
        ).resolves.toBeUndefined();
        await expect(
            sealer.open("tenant-a", "a.b.c.d.e"),
        ).resolves.toBeUndefined();
    });
});
