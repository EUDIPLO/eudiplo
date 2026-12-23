import { createHash } from "node:crypto";
import {
    BadRequestException,
    Injectable,
    Logger,
    NotFoundException,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import * as x509 from "@peculiar/x509";
import { parseX509Certificate } from "../../../shared/utils/x509-certificate-cache.js";
import { certificateChainValidityEnd } from "../domain/certificate-validity.js";
import {
    COSE_CHAIN_SUFFIX,
    certificateChainUrl,
    certificateThumbprint,
    joseCredentialHeaders,
    pemToBase64Der,
    presentedChain,
    servedCertificateChain,
} from "../domain/credential-headers.js";
import { keyChainCrlUrl } from "../domain/crl-distribution-point.js";
import { retiredKeysOf } from "../domain/retired-keys.js";
import { KeyChainUpdateDto } from "../dto/key-chain-update.dto.js";
import { KeyChainEntity } from "../entities/key-chain.entity.js";
import { KeyChainService } from "../key-chain.service.js";
import { KeyUsageType } from "../types/key-usage-type.js";
import { CrlValidationService } from "./crl-validation.service.js";

export interface FindCertOptions {
    tenantId: string;
    type: KeyUsageType;
    /**
     * Optional key chain ID to find a specific key chain.
     */
    keyId?: string;
    /**
     * Optional fallback usage type. If no key chain is found for the
     * primary `type`, a second lookup using this type is attempted.
     */
    fallbackType?: KeyUsageType;
    /**
     * Skip certificate validation (expiry and CRL check).
     * Default: false
     */
    skipValidation?: boolean;
}

/**
 * Result of certificate validation.
 */
export interface CertValidationResult {
    /** Whether the certificate passed all validations */
    isValid: boolean;
    /** Error message if validation failed */
    error?: string;
    /** Whether the certificate is expired */
    isExpired?: boolean;
    /** Whether the certificate is revoked */
    isRevoked?: boolean;
    /** Certificate expiry date */
    expiresAt?: Date;
    /** Certificate validity start date */
    validFrom?: Date;
}

/**
 * Certificate chain of a key chain's active key, with the key chain it comes
 * from. `id` and `keyId` are both the key chain ID.
 */
export interface CertificateInfo {
    id: string;
    tenantId: string;
    crt: string[];
    description?: string;
    keyId: string;
    keyChain: KeyChainEntity;
}

/**
 * Looks up and validates the certificates of key chains, which store them
 * directly (activeCertificate, rootCertificate, previousCertificate).
 */
@Injectable()
export class CertService {
    private readonly logger = new Logger(CertService.name);

    constructor(
        private readonly keyChainService: KeyChainService,
        private readonly configService: ConfigService,
        private readonly crlValidationService?: CrlValidationService,
    ) {}

    /**
     * Find a certificate by type (usage type).
     * Returns the certificate from the matching key chain.
     */
    async find(options: FindCertOptions): Promise<CertificateInfo> {
        const { tenantId, type, skipValidation, fallbackType } = options;
        const keyId = options.keyId;

        const keyChain = await this.keyChainService.findByUsageType(
            tenantId,
            type,
            keyId,
            fallbackType,
        );

        const certInfo = this.certificateInfo(tenantId, keyChain);

        if (!skipValidation) {
            const validation = await this.validateCertificate(certInfo);
            if (!validation.isValid) {
                throw new NotFoundException(
                    `Certificate validation failed: ${validation.error}`,
                );
            }
        }

        return certInfo;
    }

    /**
     * Get a certificate by ID (key chain ID).
     */
    async getCertificateById(
        tenantId: string,
        certId: string,
    ): Promise<CertificateInfo> {
        const keyChain = await this.keyChainService.getEntity(tenantId, certId);
        return this.certificateInfo(tenantId, keyChain);
    }

    /**
     * The certificates of the tenant's key chains with these IDs, by key chain
     * ID, as {@link getCertificateById} gives them. IDs without a key chain
     * are missing from the map.
     */
    async getCertificatesByIds(
        tenantId: string,
        ids: Iterable<string>,
    ): Promise<Map<string, CertificateInfo>> {
        const keyChains = await this.keyChainService.getEntities(tenantId, ids);
        return new Map(
            keyChains.map((keyChain) => [
                keyChain.id,
                this.certificateInfo(tenantId, keyChain),
            ]),
        );
    }

    private certificateInfo(
        tenantId: string,
        keyChain: KeyChainEntity,
    ): CertificateInfo {
        return {
            id: keyChain.id,
            tenantId,
            crt: this.parseCertificateChain(keyChain.activeCertificate),
            description: keyChain.description,
            keyId: keyChain.id,
            keyChain,
        };
    }

    /**
     * Get the certificate chain as an array of base64-encoded DER certificates.
     * Used for the x5c header in JWTs.
     *
     * Per JOSE/x5c usage, trust anchors must not be included in the presented
     * chain. If a root certificate is configured on the key chain and appears
     * as the trailing certificate in the active chain, it is removed.
     */
    getCertChain(cert: CertificateInfo): string[] {
        return presentedChain(cert.crt, cert.keyChain?.rootCertificate).map(
            (pem) => this.toBase64Der(pem),
        );
    }

    /**
     * The JOSE headers that the key chain's `credentialHeaders` add to a
     * credential signed with `x5c`, the chain {@link getCertChain} gives:
     * `x5u` and `x5t#S256` of the leaf.
     */
    credentialJoseHeaders(
        cert: CertificateInfo,
        x5c: string[],
    ): { x5u?: string; "x5t#S256"?: string } {
        return joseCredentialHeaders(
            cert.keyChain?.credentialHeaders,
            x5c,
            (thumbprint) =>
                certificateChainUrl(
                    this.configService.getOrThrow<string>("PUBLIC_URL"),
                    cert.tenantId,
                    cert.keyId,
                    thumbprint,
                ),
        );
    }

    /**
     * The URL of the COSE_X509 chain that the `x5u` of an mDOC signed with
     * the leaf `leafDer` names (RFC 9360, label 35).
     */
    coseChainUrl(cert: CertificateInfo, leafDer: Uint8Array): string {
        return `${certificateChainUrl(
            this.configService.getOrThrow<string>("PUBLIC_URL"),
            cert.tenantId,
            cert.keyId,
            certificateThumbprint(Buffer.from(leafDer).toString("base64")),
        )}${COSE_CHAIN_SUFFIX}`;
    }

    /**
     * The PEM chain, leaf first, that an `x5u` header points at: the chain of
     * the attestation key chain's active key or of one of its unexpired
     * retired keys whose leaf has the `x5t#S256` thumbprint, as credentials
     * present it. Served for every attestation key chain, whether or not it
     * sets `credentialHeaders.x5u` now, so that turning the header off does
     * not break what was issued with it; certificates are public, and the
     * thumbprint names one.
     * @throws NotFoundException when no such chain exists
     */
    async publishedCertificateChain(
        tenantId: string,
        keyChainId: string,
        thumbprint: string,
    ): Promise<string[]> {
        const notFound = new NotFoundException(
            "No certificate chain with this thumbprint",
        );
        const keyChain = await this.keyChainService
            .getEntity(tenantId, keyChainId)
            .catch((error: unknown) => {
                if (error instanceof NotFoundException) return undefined;
                throw error;
            });
        if (keyChain?.usageType !== KeyUsageType.Attestation) throw notFound;
        const chain = servedCertificateChain(
            {
                activeCertificate: keyChain.activeCertificate,
                rootCertificate: keyChain.rootCertificate,
                retiredKeys: retiredKeysOf(keyChain),
            },
            thumbprint,
        );
        if (!chain) throw notFound;
        return chain;
    }

    /**
     * Get only the leaf (signing) certificate as a base64-encoded DER certificate array.
     * Used for x5c headers where only the signing certificate should be included (e.g., status lists).
     */
    getLeafCertBase64(cert: CertificateInfo): string[] {
        const leafPem = cert.crt[0];
        return [this.toBase64Der(leafPem)];
    }

    /**
     * End of the certificate chain's validity: the earliest `notAfter` of the
     * chain and of the key chain's root CA certificate. Nothing the key signs
     * may stay valid after it. Undefined without a certificate.
     */
    validityEnd(cert: CertificateInfo): Date | undefined {
        return certificateChainValidityEnd([
            ...cert.crt,
            cert.keyChain?.rootCertificate,
        ]);
    }

    /**
     * Whether the leaf names no CRL but the one EUDIPLO publishes for this
     * key chain's CA. EUDIPLO revokes no certificate, so that CRL cannot
     * list the leaf: fetching it over `PUBLIC_URL` before each signature
     * would only add a round trip, or a timeout where the instance cannot
     * reach its own `PUBLIC_URL`.
     */
    private namesOnlyOwnCrl(cert: CertificateInfo): boolean {
        if (!cert.keyChain) return false;
        let urls: string[];
        try {
            urls = (
                parseX509Certificate(cert.crt[0]).getExtension(
                    x509.CRLDistributionPointsExtension,
                )?.distributionPoints ?? []
            ).flatMap(
                (point) =>
                    point.distributionPoint?.fullName?.map(
                        (name) => name.uniformResourceIdentifier ?? "",
                    ) ?? [""],
            );
        } catch {
            return false;
        }
        if (urls.length === 0) return false;
        const own = keyChainCrlUrl(
            this.configService.getOrThrow<string>("PUBLIC_URL"),
            cert.tenantId,
            cert.keyChain.id,
        );
        return (
            urls.every((url) => url === own) &&
            this.keyChainService.publishesCrl(cert.keyChain)
        );
    }

    /**
     * Validate a certificate for expiry and revocation.
     */
    async validateCertificate(
        cert: CertificateInfo,
    ): Promise<CertValidationResult> {
        try {
            const leafPem = cert.crt[0];
            const x509Cert = parseX509Certificate(leafPem);
            const now = new Date();

            // Check expiry
            if (x509Cert.notAfter < now) {
                return {
                    isValid: false,
                    isExpired: true,
                    error: `Certificate expired on ${x509Cert.notAfter.toISOString()}`,
                    expiresAt: x509Cert.notAfter,
                    validFrom: x509Cert.notBefore,
                };
            }

            // Check CRL revocation if service is available. The CRL must be
            // signed by the leaf's issuer, which is in the rest of the chain
            // or is the key chain's root CA.
            if (this.crlValidationService && !this.namesOnlyOwnCrl(cert)) {
                const issuerCandidates = [
                    ...cert.crt.slice(1),
                    cert.keyChain?.rootCertificate,
                ].filter((pem): pem is string => !!pem);
                const crlResult =
                    await this.crlValidationService.checkCertificateRevocation(
                        leafPem,
                        issuerCandidates,
                    );
                if (!crlResult.isValid && crlResult.revokedAt) {
                    return {
                        isValid: false,
                        isRevoked: true,
                        error:
                            crlResult.reason || "Certificate has been revoked",
                        expiresAt: x509Cert.notAfter,
                        validFrom: x509Cert.notBefore,
                    };
                }
            }

            return {
                isValid: true,
                expiresAt: x509Cert.notAfter,
                validFrom: x509Cert.notBefore,
            };
        } catch (error: any) {
            return {
                isValid: false,
                error: `Failed to validate certificate: ${error.message}`,
            };
        }
    }

    /**
     * Get the hostname from the PUBLIC_URL config.
     */
    private getHostname(): string {
        return new URL(this.configService.getOrThrow<string>("PUBLIC_URL"))
            .hostname;
    }

    /**
     * Add an external certificate to an existing key chain.
     * Used for storing certificates obtained from external sources (e.g., registrar).
     * The key chain keeps its description, which users select it by;
     * `defaultDescription` is only set on a key chain without one.
     */
    async addCertificate(
        tenantId: string,
        options: {
            crt: string[];
            keyId: string;
            defaultDescription?: string;
        },
    ): Promise<string> {
        const { crt, keyId, defaultDescription } = options;

        const update: KeyChainUpdateDto = { activeCertificate: crt.join("\n") };
        if (defaultDescription) {
            const keyChain = await this.keyChainService.getEntity(
                tenantId,
                keyId,
            );
            if (!keyChain.description?.trim()) {
                update.description = defaultDescription;
            }
        }
        await this.keyChainService.update(tenantId, keyId, update);

        this.logger.log(
            `[${tenantId}] Added certificate to key chain ${keyId}`,
        );

        return keyId;
    }

    /**
     * Parse a PEM certificate chain into an array of PEM strings.
     */
    private parseCertificateChain(pemChain: string): string[] {
        const certs: string[] = [];
        const certRegex =
            /-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g;
        let match;

        while ((match = certRegex.exec(pemChain)) !== null) {
            certs.push(match[0]);
        }

        // If no certificates found, treat the whole string as one cert
        if (certs.length === 0 && pemChain.includes("CERTIFICATE")) {
            certs.push(pemChain);
        }

        return certs;
    }

    /**
     * Compute the SHA-256 hash of the leaf certificate (for x509_hash client_id).
     * Returns the hash as a base64url-encoded string.
     */
    getCertHash(cert: CertificateInfo): string {
        const leafPem = cert.crt[0];
        const x509Cert = parseX509Certificate(leafPem);
        const hash = createHash("sha256")
            .update(Buffer.from(x509Cert.rawData))
            .digest();
        // Return as base64url (no padding)
        return hash.toString("base64url");
    }

    /**
     * Return a DNS Subject Alternative Name of the leaf certificate: the one
     * that equals `preferredHost` when the certificate has it, otherwise the
     * first one.
     */
    getCertDnsName(cert: CertificateInfo, preferredHost?: string): string {
        const leafPem = cert.crt[0];
        const x509Cert = parseX509Certificate(leafPem);
        const san = x509Cert.getExtension(x509.SubjectAlternativeNameExtension);
        const dnsNames =
            san?.names.items.filter((name) => name.type === x509.DNS) ?? [];
        const dnsName =
            dnsNames.find(
                (name) =>
                    preferredHost !== undefined &&
                    name.value.toLowerCase() === preferredHost.toLowerCase(),
            ) ?? dnsNames[0];

        if (!dnsName) {
            throw new BadRequestException(
                "x509_san_dns requires a DNS Subject Alternative Name in the leaf certificate",
            );
        }

        return dnsName.value;
    }

    private toBase64Der(pem: string): string {
        try {
            const x509Cert = parseX509Certificate(pem);
            // Convert raw DER bytes to base64 (not base64url)
            return Buffer.from(x509Cert.rawData).toString("base64");
        } catch {
            // If parsing fails, try to extract base64 from PEM directly
            return pemToBase64Der(pem);
        }
    }
}
