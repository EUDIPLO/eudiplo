import { keyChainCertificateIssuer } from "../../../../crypto/key/domain/certificate-issuer.js";
import { KeyUsageType } from "../../../../crypto/key/types/key-usage-type.js";

/**
 * Settings for signed Credential Issuer metadata. Without them, a request
 * for `application/jwt` gets the metadata signed with the tenant's default
 * access key chain.
 */
export interface SignedMetadataSettings {
    /** `false` serves unsigned metadata only. Default: `true`. */
    enabled?: boolean;
    /**
     * Key chain with usage type `access` and a CA-issued certificate that
     * signs the metadata, instead of the tenant's default access key chain.
     */
    keyChainId?: string;
    /** `exp` - `iat` of the JWT in seconds. */
    lifetimeSeconds?: number;
}

/** Whether the metadata is served signed to a wallet that asks for it. */
export function signsMetadata(
    settings: SignedMetadataSettings | null | undefined,
): boolean {
    return settings?.enabled !== false;
}

/** What {@link signedMetadataKeyChainRefusal} reads from a key chain. */
export interface SignedMetadataKeyChain {
    usageType: unknown;
    activeCertificate?: string | null;
    rootCertificate?: string | null;
}

/**
 * Why the key chain cannot sign the Credential Issuer metadata, or undefined
 * when it can. It needs usage type `access`, as the access certificate is
 * what authenticates the issuer to the wallet, and a certificate that is not
 * self-signed: HAIP 1.0 Section 4.1 resolves the key from `x5c` and forbids a
 * self-signed signing certificate.
 */
export function signedMetadataKeyChainRefusal(
    keyChainId: string,
    keyChain: SignedMetadataKeyChain | null | undefined,
): string | undefined {
    const name = JSON.stringify(keyChainId);
    if (!keyChain) {
        return `Key chain ${name} does not exist in this tenant.`;
    }
    const usageRefusal = signedMetadataKeyChainUsageRefusal(
        keyChainId,
        keyChain.usageType,
    );
    if (usageRefusal) return usageRefusal;
    switch (keyChainCertificateIssuer(keyChain)) {
        case "unreadable":
            return `Key chain ${name} has no readable certificate; signed issuer metadata carries its certificate chain in x5c.`;
        case "self":
            return `Key chain ${name} has a self-signed certificate; signed issuer metadata needs a certificate issued by a CA (HAIP 1.0 Section 4.1).`;
        default:
            return undefined;
    }
}

/**
 * Why a key chain of this usage type cannot sign the Credential Issuer
 * metadata, or undefined for usage type `access`.
 */
export function signedMetadataKeyChainUsageRefusal(
    keyChainId: string,
    usageType: unknown,
): string | undefined {
    return usageType === KeyUsageType.Access
        ? undefined
        : `Key chain ${JSON.stringify(keyChainId)} has usage type ${JSON.stringify(usageType)}; signedMetadata.keyChainId needs a key chain with usage type "access".`;
}
