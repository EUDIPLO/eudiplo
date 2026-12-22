import {
    MDOC_IMAGE_ELEMENTS,
    MDOC_IMAGE_FIELD_MESSAGE,
} from "@eudiplo/config-format/mdoc-image-elements.js";
import { Inject, Injectable, Logger } from "@nestjs/common";
import type { Sign1Context } from "@owf/cose";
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
    UnprotectedHeaders,
} from "@owf/mdoc";
import { exportJWK, importX509 } from "jose";
import { CertService } from "../../../../../crypto/key/cert/cert.service.js";
import {
    normalizedCredentialHeaders,
    presentedX5chain,
} from "../../../../../crypto/key/domain/credential-headers.js";
import { toPublicJwk } from "../../../../../crypto/key/domain/public-jwk.js";
import { arePublicJwksEquivalent } from "../../../../../crypto/key/domain/public-jwk-match.js";
import { signingAlgForJwk } from "../../../../../crypto/key/domain/signing-algs.js";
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
import { signingServiceCall } from "../../domain/credential-signing-failed.js";
import {
    boundCredentialExpiry,
    expiryWithinSourceValidity,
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

/** COSE header parameter `x5chain` (RFC 9360, label 33). */
const COSE_X5CHAIN = 33;
/** COSE header parameter `x5u` (RFC 9360, label 35). */
const COSE_X5U = 35;

/** What {@link withProtectedHeaders} adds to the protected header. */
interface ProtectedHeaderChanges {
    /** `x5u`: the URL of the COSE_X509 chain EUDIPLO serves. */
    x5u?: string;
    /** Move `x5chain` from the unprotected into the protected header. */
    x5chain?: boolean;
}

/**
 * The IssuerSigned with `x5u` added to the protected header of its
 * IssuerAuth, or `x5chain` moved there from the unprotected header, signed
 * over the same MSO. `@owf/mdoc` 0.11 builds the headers itself and only
 * offers `includeX5t`, so the IssuerAuth it built is replaced. That one is
 * built with {@link unsignedSign1}, so the signing service is called once
 * per credential.
 */
async function withProtectedHeaders(
    issuerSigned: IssuerSigned,
    changes: ProtectedHeaderChanges,
    signingKey: CoseKey,
    algorithm: SignatureAlgorithm,
    sign: Sign1Context["sign"],
): Promise<IssuerSigned> {
    const built = issuerSigned.issuerAuth;
    const protectedHeaders = new Map<number, unknown>(
        built.protectedHeaders.headers as unknown as Map<number, unknown>,
    );
    const unprotectedHeaders = new Map<number, unknown>(
        built.unprotectedHeaders.headers as unknown as Map<number, unknown>,
    );
    if (changes.x5u) protectedHeaders.set(COSE_X5U, changes.x5u);
    if (changes.x5chain) {
        const x5chain = unprotectedHeaders.get(COSE_X5CHAIN);
        if (x5chain === undefined) {
            throw new Error(
                "mDOC issuance failed: the IssuerAuth carries no x5chain to put into the protected header",
            );
        }
        protectedHeaders.set(COSE_X5CHAIN, x5chain);
        unprotectedHeaders.delete(COSE_X5CHAIN);
    }
    const issuerAuth = await IssuerAuth.create({
        payload: built.mobileSecurityObject,
        protectedHeaders: ProtectedHeaders.create({ protectedHeaders }),
        unprotectedHeaders: UnprotectedHeaders.create({
            unprotectedHeaders: unprotectedHeaders as unknown as Parameters<
                typeof UnprotectedHeaders.create
            >[0]["unprotectedHeaders"],
        }),
    }).sign({ signingKey, algorithm }, { sign });
    return IssuerSigned.create({
        issuerNamespaces: issuerSigned.issuerNamespaces,
        issuerAuth,
    });
}

/**
 * A COSE_Sign1 `sign` that calls no signing service: for an IssuerAuth
 * that {@link withProtectedHeaders} replaces before the credential leaves the
 * issuer.
 */
const unsignedSign1: Sign1Context["sign"] = () =>
    Promise.resolve(new Uint8Array(0));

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
    /** See `CredentialIssuanceContext.sourceValidUntil`. */
    sourceValidUntil?: Date;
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

        // Get signing certificate
        const certificate = await this.certService.find({
            tenantId: session.tenantId,
            type: KeyUsageType.Attestation,
            keyId: credentialConfiguration.keyChainId,
        });

        // The key chain's KMS provider signs (`db`, HSM, CSC and the
        // others): the private key is not read here.
        const keyChain = await this.keyChainService.getEntity(
            session.tenantId,
            certificate.keyId,
        );
        const signingAlg = signingAlgForJwk(keyChain.activeJwk);
        const headers = normalizedCredentialHeaders(keyChain.credentialHeaders);
        const publicKey = toPublicJwk(keyChain.activeJwk) as Jwk;
        // Only the call to the KMS provider counts as a signing failure.
        const kmsSign1: Sign1Context["sign"] = signingServiceCall(
            ({ toBeSigned }) =>
                this.keyChainService.signBytes(
                    toBeSigned,
                    session.tenantId,
                    certificate.keyId,
                ),
        );

        // Leaf first, without the trust anchor: the x5chain carries the
        // document signer and any intermediates, not the IACA the reader
        // trusts.
        const certificateChain = presentedX5chain(
            certificate.crt,
            certificate.keyChain?.rootCertificate,
        ).map((certPem) => {
            const x509Cert = parseX509Certificate(certPem);
            return new Uint8Array(x509Cert.rawData.slice(0));
        });

        // ETSI TS 119 472-1 QEAA-6.6.2-02 also wants x5u in the protected
        // header, pointing at the COSE_X509 chain EUDIPLO serves.
        const x5u = headers?.x5u
            ? this.certService.coseChainUrl(certificate, certificateChain[0])
            : undefined;

        // With x5u or a protected x5chain, the IssuerAuth @owf/mdoc builds
        // is replaced by withProtectedHeaders, which signs; without, it is
        // the one issued.
        const headerChanges: ProtectedHeaderChanges | undefined =
            x5u || headers?.protectedX5chain
                ? { x5u, x5chain: headers?.protectedX5chain }
                : undefined;
        const issuer = new Issuer(docType, {
            ...mdocContext,
            cose: {
                sign1: {
                    sign: headerChanges ? unsignedSign1 : kmsSign1,
                    verify: mdocContext.cose.sign1.verify,
                },
            },
        });
        this.addClaimsToIssuer(
            issuer,
            credentialConfiguration.fields as any,
            mdocDefaultNamespace(docType),
            claims,
        );
        if (options.issuancePolicy) {
            issuer.addIssuerNamespace(MDOC_POLICY_NAMESPACE, {
                [CREDENTIAL_POLICY_OID_CLAIM]: options.issuancePolicy.oid,
            });
        }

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

        // Ensure the key the provider signs with matches the embedded leaf certificate.
        await this.assertSigningKeyMatchesLeafCertificate(
            publicKey,
            signingAlg,
            certificate.crt[0],
        );

        // Set validity dates: the offer's lifetime, else lifeTime from the
        // config, else one year, ending with the validity of the claim
        // source's data and before the status maintenance period of the
        // attestations the credential follows.
        const lifetime = effectiveCredentialLifetime(
            credentialConfiguration,
            options.offerLifetimeSeconds,
        );
        const rounded = roundedCredentialValidity(
            lifetime.seconds ?? DEFAULT_MDOC_LIFETIME_SECONDS,
        );
        const boundExpiry =
            boundCredentialExpiry(
                expiryWithinSourceValidity(
                    rounded.expiresAt,
                    options.sourceValidUntil,
                ),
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
                // @owf/cose checks that the key fits the algorithm, so the
                // public key stands for the key the KMS provider signs with.
                const signingKey = CoseKey.fromJwk(publicKey);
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
                        sourceValidUntil: options.sourceValidUntil,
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
                            headerChanges
                                ? await withProtectedHeaders(
                                      issuerSigned,
                                      headerChanges,
                                      signingKey,
                                      signSpec.algorithm,
                                      kmsSign1,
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
        signingJwk: Jwk,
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

        if (
            !certPublicJwk ||
            !arePublicJwksEquivalent(signingJwk, certPublicJwk)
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
