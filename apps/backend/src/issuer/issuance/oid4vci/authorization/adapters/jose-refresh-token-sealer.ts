import { hkdfSync } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import { CompactEncrypt, compactDecrypt, decodeProtectedHeader } from "jose";
import {
    ENCRYPTION_KEY_PROVIDER,
    type EncryptionKeyProvider,
} from "../../../../../platform/data-encryption/providers/encryption-key-provider.interface.js";
import {
    isSealedRefreshGrant,
    looksSealed,
    type SealedRefreshGrant,
} from "../domain/sealed-refresh-grant.js";
import type { RefreshTokenSealer } from "../ports/refresh-token-sealer.js";

/** HKDF `info` of the sealing key; keeps it independent of the at-rest key. */
const HKDF_INFO = "eudiplo-refresh-token-seal";
/** `typ` of a sealed refresh token. */
const TOKEN_TYPE = "eudiplo-rt+jwe";

/**
 * Seals refresh tokens as compact JWE with `dir` and `A256GCM`. The key is
 * derived with HKDF from the root key of data at rest
 * ({@link ENCRYPTION_KEY_PROVIDER}), so it is never stored, and changing that
 * key invalidates every sealed token. The tenant is in the protected header,
 * which AES-GCM authenticates, so a token of one tenant does not open for
 * another.
 */
@Injectable()
export class JoseRefreshTokenSealer implements RefreshTokenSealer {
    private key?: Promise<Uint8Array>;

    constructor(
        @Inject(ENCRYPTION_KEY_PROVIDER)
        private readonly keyProvider: EncryptionKeyProvider,
    ) {}

    async seal(grant: SealedRefreshGrant): Promise<string> {
        return new CompactEncrypt(
            new TextEncoder().encode(JSON.stringify(grant)),
        )
            .setProtectedHeader({
                alg: "dir",
                enc: "A256GCM",
                typ: TOKEN_TYPE,
                tid: grant.tid,
            })
            .encrypt(await this.sealingKey());
    }

    async open(
        tenantId: string,
        refreshToken: string,
    ): Promise<SealedRefreshGrant | undefined> {
        if (!looksSealed(refreshToken)) return undefined;
        try {
            const header = decodeProtectedHeader(refreshToken);
            if (header.typ !== TOKEN_TYPE || header.tid !== tenantId)
                return undefined;
            const { plaintext } = await compactDecrypt(
                refreshToken,
                await this.sealingKey(),
                {
                    keyManagementAlgorithms: ["dir"],
                    contentEncryptionAlgorithms: ["A256GCM"],
                },
            );
            const grant: unknown = JSON.parse(
                new TextDecoder().decode(plaintext),
            );
            return isSealedRefreshGrant(grant) && grant.tid === tenantId
                ? grant
                : undefined;
        } catch {
            // Not a JWE, sealed under another key, or changed.
            return undefined;
        }
    }

    private sealingKey(): Promise<Uint8Array> {
        // A failed fetch of the root key is tried again on the next call.
        this.key ??= this.keyProvider
            .getKey()
            .then(
                (rootKey) =>
                    new Uint8Array(
                        hkdfSync("sha256", rootKey, "", HKDF_INFO, 32),
                    ),
            )
            .catch((error: unknown) => {
                this.key = undefined;
                throw error;
            });
        return this.key;
    }
}
