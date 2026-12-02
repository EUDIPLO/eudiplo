import {
    MDOC_IMAGE_ELEMENTS,
    MDOC_IMAGE_FIELD_MESSAGE,
} from "@eudiplo/config-format/mdoc-image-elements.js";
import { Inject, Injectable, Logger } from "@nestjs/common";
import type { Jwk } from "@owf/jose";
import {
    CoseKey,
    DeviceKey,
    Issuer,
    IssuerAuth,
    IssuerSigned,
    ProtectedHeaders,
    SignatureAlgorithm,
    StatusOptions,
} from "@owf/mdoc";
import { exportJWK, importX509 } from "jose";
import { CertService } from "../../../../../crypto/key/cert/cert.service.js";
import { normalizedCredentialHeaders } from "../../../../../crypto/key/domain/credential-headers.js";
import {
    signingAlgForJwk,
    signingAlgSpec,
} from "../../../../../crypto/key/domain/signing-algs.js";
import { KeyChainService } from "../../../../../crypto/key/key-chain.service.js";
import type { KmsSigningAlg } from "../../../../../crypto/key/kms/kms-adapter.js";
import { KeyUsageType } from "../../../../../crypto/key/types/key-usage-type.js";
import {
    EVENT_RECORDER,
    type EventRecorder,
    NO_EVENTS,
} from "../../../../../event-register/ports/event-recorder.js";
import type { SessionData as Session } from "../../../../../session/domain/session-data.js";
import { parseX509Certificate } from "../../../../../shared/utils/x509-certificate-cache.js";
import { mdocContext } from "../../../../../verifier/presentations/mdoc-context.js";
import type { IssuedStatusEntry } from "../../../../status-list/domain/issued-status-entry.js";
import type { WalletUnitReference } from "../../../../status-list/domain/wallet-unit-reference.js";
import { StatusListService } from "../../../../status-list/status-list.service.js";
import {
    CREDENTIAL_POLICY_OID_CLAIM,
    MDOC_POLICY_NAMESPACE,
} from "../../../issuance-policy/domain/issuance-policy.js";
import { signWithEvidence } from "../../application/sign-with-evidence.js";
import { signWithStatusEntry } from "../../application/sign-with-status-entry.js";
import { InvalidCredentialClaims } from "../../domain/credential-claims-validation.js";
import type { CredentialConfiguration } from "../../domain/credential-configuration.js";
import type { AppliedIssuancePolicy } from "../../domain/credential-issuer-format.js";
import {
    DEFAULT_MDOC_LIFETIME_SECONDS,
    effectiveCredentialLifetime,
} from "../../domain/credential-lifetime.js";
import {
    boundCredentialExpiry,
    maintenancePeriodEnd,
} from "../../domain/maintenance-period.js";
import { credentialExpiryWithinCertificate } from "../../domain/signing-certificate-coverage.js";
import { formattedClaimFields } from "../../utils/derive.js";
import {
    buildClaimsByNamespace,
    mdocDefaultNamespace,
} from "../../utils/index.js";
import {
    clampCredentialValidityToCertificate,
    roundedCredentialValidity,
} from "../credential-time.util.js";
import { encodeMdocFormattedClaims } from "./mdoc-date-claims.js";

/** COSE header parameter `x5u` (RFC 9360, label 35). */
const COSE_X5U = 35;

/**
 * The IssuerSigned with `x5u` added to the protected header of its
 * IssuerAuth, signed again over the same MSO. `@owf/mdoc` 0.11 builds the
 * protected header itself and only offers `includeX5t`, so the IssuerAuth
 * it signed is replaced.
 */
async function withProtectedX5u(
    issuerSigned: IssuerSigned,
    x5u: string,
    signingKey: CoseKey,
    algorithm: SignatureAlgorithm,
): Promise<IssuerSigned> {
    const signed = issuerSigned.issuerAuth;
    const protectedHeaders = new Map<number, unknown>(
        signed.protectedHeaders.headers as unknown as Map<number, unknown>,
    );
    protectedHeaders.set(COSE_X5U, x5u);
    const issuerAuth = await IssuerAuth.create({
        payload: signed.mobileSecurityObject,
        protectedHeaders: ProtectedHeaders.create({ protectedHeaders }),
        unprotectedHeaders: signed.unprotectedHeaders,
    }).sign({ signingKey, algorithm }, { sign: mdocContext.cose.sign1.sign });
    return IssuerSigned.create({
        issuerNamespaces: issuerSigned.issuerNamespaces,
        issuerAuth,
    });
}

export interface MdocIssueOptions {
    credentialConfiguration: CredentialConfiguration;
    deviceKey: Jwk;
    session: Session;
    claims: Record<string, any>;
    issuanceSetId?: string;
    /** Wallet unit attestation that attested the holder key, if any. */
    walletUnit?: WalletUnitReference;
    /** The issuance policy; its OID is added in {@link MDOC_POLICY_NAMESPACE}. */
    issuancePolicy?: AppliedIssuancePolicy;
    /** Receives the status entry of the signed credential, if it has one. */
    issuedStatusEntries?: IssuedStatusEntry[];
    /** Credential lifetime the offer set; only shortens `lifeTime`. */
    offerLifetimeSeconds?: number;
}

/**
 * Service for issuing mDOC credentials following ISO 18013-5.
 */
@Injectable()
export class MdocIssuerService {
    private readonly logger = new Logger(MdocIssuerService.name);

    constructor(
        private readonly certService: CertService,
        private readonly keyChainService: KeyChainService,
        private readonly statusListService: StatusListService,
        @Inject(EVENT_RECORDER)
        private readonly events: EventRecorder = NO_EVENTS,
    ) {}

    /**
     * Issues an mDOC credential.
     * @param options - The issuance options
     * @returns The issued mDOC credential as base64url encoded string for OID4VCI
     */
    async issue(options: MdocIssueOptions): Promise<string> {
        const {
            credentialConfiguration,
            deviceKey,
            session,
            claims,
            issuanceSetId,
            walletUnit,
        } = options;

        // Get the docType from the credential configuration
        // Support both docType (camelCase) and doctype (lowercase per OID4VCI spec)
        // Default to mDL if not specified
        const docType =
            credentialConfiguration.config.docType ||
            (credentialConfiguration.config as any).doctype ||
            "org.iso.18013.5.1.mDL";

        const issuer = new Issuer(docType, mdocContext);

        const defaultNamespace = mdocDefaultNamespace(docType);
        this.addClaimsToIssuer(
            issuer,
            credentialConfiguration.fields as any,
            defaultNamespace,
            claims,
        );
        if (options.issuancePolicy) {
            issuer.addIssuerNamespace(MDOC_POLICY_NAMESPACE, {
                [CREDENTIAL_POLICY_OID_CLAIM]: options.issuancePolicy.oid,
            });
        }

        // Get signing certificate
        const certificate = await this.certService.find({
            tenantId: session.tenantId,
            type: KeyUsageType.Attestation,
            keyId: credentialConfiguration.keyChainId,
        });

        // Get the private key for signing via KeyChainEntity
        const keyChain = await this.keyChainService.getEntity(
            session.tenantId,
            certificate.keyId,
        );
        const signingAlg = signingAlgForJwk(keyChain.activeJwk);
        const headers = normalizedCredentialHeaders(keyChain.credentialHeaders);
        const privateKey = await exportJWK(
            await crypto.subtle.importKey(
                "jwk",
                keyChain.activeJwk,
                { name: "ECDSA", namedCurve: signingAlgSpec(signingAlg).crv },
                true,
                ["sign"],
            ),
        );

        // Convert all certificates in the chain to Uint8Array
        // certificate.crt is an array: [leaf, intermediate..., root]
        const certificateChain = certificate.crt.map((certPem) => {
            const x509Cert = parseX509Certificate(certPem);
            return new Uint8Array(x509Cert.rawData.slice(0));
        });

        // Diagnostic: log the leaf cert that will be embedded in the mDOC.
        try {
            const leaf = parseX509Certificate(certificate.crt[0]);
            const thumb = Buffer.from(
                await crypto.subtle.digest("SHA-256", leaf.rawData),
            )
                .toString("hex")
                .toUpperCase()
                .replace(/(.{2})/g, "$1:")
                .slice(0, -1);
            this.logger.log(
                `mDOC issuance: tenant=${session.tenantId} keyChainId=${certificate.keyId} leaf.subject="${leaf.subject}" thumbprint=${thumb}`,
            );
        } catch {
            // ignore diagnostic failures
        }

        // Ensure the private key used for signing matches the embedded leaf certificate.
        await this.assertSigningKeyMatchesLeafCertificate(
            privateKey as Jwk,
            signingAlg,
            certificate.crt[0],
        );

        // Set validity dates: the offer's lifetime, else lifeTime from the
        // config, else one year, ending before the status maintenance period
        // of the attestations the credential follows.
        const lifetime = effectiveCredentialLifetime(
            credentialConfiguration,
            options.offerLifetimeSeconds,
        );
        const rounded = roundedCredentialValidity(
            lifetime.seconds ?? DEFAULT_MDOC_LIFETIME_SECONDS,
        );
        const boundExpiry =
            boundCredentialExpiry(
                rounded.expiresAt,
                maintenancePeriodEnd(
                    credentialConfiguration.revokeWithWalletUnit,
                    walletUnit,
                    session.walletInstanceStatus,
                ),
            ) ?? rounded.expiresAt;
        // Never valid after the signing certificate chain: a configured
        // lifetime that would outlive it is refused, the default is capped.
        const coveredExpiry = credentialExpiryWithinCertificate(
            boundExpiry,
            this.certService.validityEnd(certificate),
            {
                configured: lifetime.source !== "default",
                keyChainId: certificate.keyId,
            },
        );
        // The signed date lies within the leaf certificate's validity, as
        // ISO 18013-5 checks it against it.
        const leafCertificate = parseX509Certificate(certificate.crt[0]);
        let issuedAt: number;
        let expiresAt: number;
        try {
            ({ issuedAt, expiresAt } = clampCredentialValidityToCertificate(
                { issuedAt: rounded.issuedAt, expiresAt: coveredExpiry },
                leafCertificate,
            ));
        } catch (error) {
            throw new Error(
                `mDOC issuance failed for key chain ${certificate.keyId}: ${(error as Error).message}`,
            );
        }
        const signed = new Date(issuedAt * 1000);
        const validFrom = new Date(signed);
        const validUntil = new Date(expiresAt * 1000);

        // If status management is enabled, create an entry and map it to mDOC status format.
        let status: StatusOptions | undefined;
        if (credentialConfiguration.statusManagement) {
            const statusPayload = await this.statusListService.createEntry(
                session,
                credentialConfiguration.id,
                credentialConfiguration,
                issuanceSetId,
                walletUnit,
                validUntil,
                certificate.keyId,
                // mDOC verifiers fetch the CWT (ISO/IEC 18013-5 status).
                "cwt",
            );
            const statusList = statusPayload.status?.status_list;
            if (statusList) {
                status = {
                    statusList: {
                        idx: statusList.idx,
                        uri: statusList.uri,
                    },
                };
            }
        }

        const statusEntry = status?.statusList;
        const encoded = await signWithStatusEntry(
            this.statusListService,
            session,
            statusEntry,
            options.issuedStatusEntries,
            () => {
                // Sign the mDOC
                const signingKey = CoseKey.fromJwk(privateKey as Jwk);
                const signSpec: Parameters<typeof issuer.sign>[0] = {
                    signingKey,
                    certificates: certificateChain,
                    algorithm: SignatureAlgorithm[signingAlg],
                    digestAlgorithm: "SHA-256",
                    deviceKeyInfo: {
                        deviceKey: DeviceKey.fromJwk(deviceKey),
                    },
                    validityInfo: { signed, validFrom, validUntil },
                    status,
                    // SHA-256 x5t of the leaf in the protected header (RFC 9360), as
                    // the second edition of ISO/IEC 18013-5 recommends and ETSI TS
                    // 119 472-1 QEAA-6.6.2-02/-03 require.
                    includeX5t: headers?.thumbprint === true,
                };
                // ETSI TS 119 472-1 QEAA-6.6.2-02 also wants x5u in the protected
                // header, pointing at the COSE_X509 chain EUDIPLO serves.
                const x5u = headers?.x5u
                    ? this.certService.coseChainUrl(
                          certificate,
                          certificateChain[0],
                      )
                    : undefined;
                return signWithEvidence(
                    this.events,
                    {
                        session,
                        credentialConfigurationId: credentialConfiguration.id,
                        format: "mso_mdoc",
                        configuration: credentialConfiguration,
                        configurationVersion:
                            credentialConfiguration.version ?? 1,
                        issuancePolicy: options.issuancePolicy,
                        lifetime,
                        payload: {
                            docType,
                            claims,
                            deviceKey,
                            validityInfo: { signed, validFrom, validUntil },
                            status: status ?? null,
                        },
                        statusList: status?.statusList
                            ? {
                                  uri: status.statusList.uri,
                                  index: status.statusList.idx,
                              }
                            : undefined,
                        keyChainId: certificate.keyId,
                        kmsProvider: keyChain.kmsProvider,
                        algorithm: signingAlg,
                    },
                    async () => {
                        const issuerSigned = await issuer.sign(signSpec);
                        return (
                            x5u
                                ? await withProtectedX5u(
                                      issuerSigned,
                                      x5u,
                                      signingKey,
                                      signSpec.algorithm,
                                  )
                                : issuerSigned
                        ).encodedForOid4Vci;
                    },
                );
            },
        );

        this.logger.debug(
            `Issued mDOC credential for docType: ${docType}, tenant: ${session.tenantId}`,
        );

        // Return the encoded credential for OID4VCI
        return encoded;
    }

    private async assertSigningKeyMatchesLeafCertificate(
        privateJwk: Jwk,
        alg: KmsSigningAlg,
        leafCertificatePem?: string,
    ): Promise<void> {
        if (!leafCertificatePem) {
            throw new Error(
                "mDOC issuance failed: no leaf certificate configured on the selected attestation key chain",
            );
        }

        // jose rejects a certificate whose key is on another curve than alg.
        let certPublicJwk: Jwk | undefined;
        let importError: string | undefined;
        try {
            certPublicJwk = (await exportJWK(
                await importX509(leafCertificatePem, alg, {
                    extractable: true,
                }),
            )) as Jwk;
        } catch (error) {
            importError =
                error instanceof Error ? error.message : String(error);
        }

        const privateJwkPublicPart = {
            kty: privateJwk.kty,
            crv: privateJwk.crv,
            x: privateJwk.x,
            y: privateJwk.y,
        };
        const certJwkPublicPart = certPublicJwk && {
            kty: certPublicJwk.kty,
            crv: certPublicJwk.crv,
            x: certPublicJwk.x,
            y: certPublicJwk.y,
        };

        if (
            !certJwkPublicPart ||
            privateJwkPublicPart.kty !== certJwkPublicPart.kty ||
            privateJwkPublicPart.crv !== certJwkPublicPart.crv ||
            privateJwkPublicPart.x !== certJwkPublicPart.x ||
            privateJwkPublicPart.y !== certJwkPublicPart.y
        ) {
            this.logger.error(
                "mDOC issuance key mismatch: active signing key does not match leaf certificate public key",
            );
            const cause = importError ? ` (${importError})` : "";
            throw new Error(
                `mDOC issuance failed: signing key does not match the embedded attestation certificate${cause}. Regenerate or re-import the certificate for this key chain.`,
            );
        }
    }

    /**
     * Adds the claims per namespace. Claims of fields with a `format` are
     * encoded as `full-date` (tag 1004), `tdate` (tag 0) or a byte string
     * (`byte`); fields without one keep their JSON value, so a date stays a
     * text string.
     * @throws InvalidCredentialClaims when a date claim is not a valid date,
     * or an image element (`portrait`, see `MDOC_IMAGE_ELEMENTS`) would be
     * issued as anything but a byte string
     */
    private addClaimsToIssuer(
        issuer: Issuer,
        fields: any,
        defaultNamespace: string,
        inputClaims: Record<string, any>,
    ): void {
        const claimsByNamespace = buildClaimsByNamespace(
            fields,
            defaultNamespace,
        );
        const formattedFields = formattedClaimFields(
            fields ?? [],
            defaultNamespace,
        );
        let claims = inputClaims;
        if (formattedFields.length > 0) {
            // The caller's claims stay JSON: other credentials of the same
            // request may be issued from them.
            claims = structuredClone(inputClaims);
            encodeMdocFormattedClaims(
                claims,
                formattedFields,
                (field) => field.path,
            );
            for (const field of formattedFields) {
                if (
                    field.namespace !== undefined &&
                    Object.hasOwn(claimsByNamespace, field.namespace)
                ) {
                    encodeMdocFormattedClaims(
                        claimsByNamespace[field.namespace],
                        [field],
                        (field) => field.namespacePath,
                    );
                }
            }
        }
        const namespaceNames = new Set(Object.keys(claimsByNamespace));
        const defaultNamespaceClaims =
            claims && typeof claims === "object" && !Array.isArray(claims)
                ? Object.fromEntries(
                      Object.entries(claims).filter(
                          ([key]) => !namespaceNames.has(key),
                      ),
                  )
                : {};

        // Merge claims per namespace first, then add each namespace once.
        // This avoids duplicate issuer-signed items when fallback claims map
        // to the same default namespace already populated from field defaults.
        const mergedClaimsByNamespace: Record<
            string,
            Record<string, unknown>
        > = {};

        for (const [ns, nsClaims] of Object.entries(claimsByNamespace)) {
            mergedClaimsByNamespace[ns] = {
                ...nsClaims,
            };
        }

        if (Object.keys(defaultNamespaceClaims).length > 0) {
            const existingDefaultNamespaceClaims =
                mergedClaimsByNamespace[defaultNamespace] ?? {};
            mergedClaimsByNamespace[defaultNamespace] = {
                ...existingDefaultNamespaceClaims,
                ...defaultNamespaceClaims,
            };
        }

        assertMdocImageClaimsAreBytes(mergedClaimsByNamespace);

        for (const [ns, nsClaims] of Object.entries(mergedClaimsByNamespace)) {
            if (Object.keys(nsClaims).length === 0) {
                continue;
            }
            issuer.addIssuerNamespace(ns, nsClaims);
        }
    }
}

/**
 * Refuses to issue an image element (`portrait` and the others of
 * `MDOC_IMAGE_ELEMENTS`) as anything but a byte string: a configuration
 * stored before the check, or a claim of an element without a field, would
 * otherwise put it in the credential as text.
 * @throws InvalidCredentialClaims naming the element, never the value
 */
function assertMdocImageClaimsAreBytes(
    claimsByNamespace: Record<string, Record<string, unknown>>,
): void {
    for (const [namespace, elements] of Object.entries(MDOC_IMAGE_ELEMENTS)) {
        const claims = claimsByNamespace[namespace];
        if (!claims) continue;
        for (const element of elements) {
            if (
                Object.hasOwn(claims, element) &&
                !(claims[element] instanceof Uint8Array)
            ) {
                throw new InvalidCredentialClaims(
                    `Claim ${namespace}/${element} ${MDOC_IMAGE_FIELD_MESSAGE}`,
                );
            }
        }
    }
}
