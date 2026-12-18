import { createHash } from "node:crypto";
import { Injectable, NotFoundException } from "@nestjs/common";
import { KeyChainService } from "../key-chain.service.js";

const DAY_MS = 24 * 60 * 60 * 1000;
/**
 * nextUpdate after thisUpdate. ISO/IEC 18013-5 Annex B allows at most 90
 * days; a week leaves room for a verifier that caches the CRL.
 */
const NEXT_UPDATE_AFTER_MS = 7 * DAY_MS;

interface CachedCrl {
    /** The signed CRL, or the signature still running. */
    der: Promise<Buffer>;
    thisUpdate: number;
    /** The CA certificate the CRL was signed for. */
    caFingerprint: string;
}

/**
 * Publishes the CRL of an attestation key chain's CA when EUDIPLO is its
 * issuing authority ({@link KeyChainService.publishesCrl}); the document
 * signer certificates the CA issues name it as their CRL distribution
 * point.
 *
 * thisUpdate is the start of the current UTC day and the CRL number is
 * thisUpdate in seconds, so every instance publishes the same number for a
 * day and numbers only increase (RFC 5280 5.2.3), across restarts and
 * instances, without being stored. Each instance signs once a day per key
 * chain and serves the CRL from memory in between; concurrent requests
 * share one signature, so the public endpoint cannot make the KMS sign on
 * every request.
 */
@Injectable()
export class KeyChainCrlService {
    private readonly cache = new Map<string, CachedCrl>();

    constructor(private readonly keyChains: KeyChainService) {}

    async crl(
        tenantId: string,
        keyChainId: string,
        now: Date = new Date(),
    ): Promise<Buffer> {
        const notFound = new NotFoundException(
            "No CRL is published for this key chain",
        );
        const keyChain = await this.keyChains
            .getEntity(tenantId, keyChainId)
            .catch((error: unknown) => {
                if (error instanceof NotFoundException) return undefined;
                throw error;
            });
        if (!keyChain || !this.keyChains.publishesCrl(keyChain)) {
            throw notFound;
        }

        const key = `${tenantId}\u0000${keyChainId}`;
        const caFingerprint = createHash("sha256")
            .update(keyChain.rootCertificate!)
            .digest("hex");
        const thisUpdate = Math.floor(now.getTime() / DAY_MS) * DAY_MS;
        const cached = this.cache.get(key);
        if (
            cached?.caFingerprint === caFingerprint &&
            cached.thisUpdate === thisUpdate
        ) {
            return cached.der;
        }

        const der = this.keyChains
            .createCrl(keyChain, {
                thisUpdate: new Date(thisUpdate),
                nextUpdate: new Date(thisUpdate + NEXT_UPDATE_AFTER_MS),
                crlNumber: BigInt(thisUpdate / 1000),
            })
            .then((signed) => {
                if (!signed) throw notFound;
                return Buffer.from(signed);
            });
        const entry = { der, thisUpdate, caFingerprint };
        this.cache.set(key, entry);
        // A failed signature is not kept: the next request tries again.
        der.catch(() => {
            if (this.cache.get(key) === entry) this.cache.delete(key);
        });
        return der;
    }
}
