import { Inject, Injectable } from "@nestjs/common";
import { digest, generateSalt } from "@owf/crypto";
import type { Jwk } from "@owf/jose";
import type { StatusClaim } from "@owf/token-status-list";
import { SdJwtVcInstance } from "@sd-jwt/sd-jwt-vc";
import { CertService } from "../../../../../crypto/key/cert/cert.service.js";
import { KeyChainService } from "../../../../../crypto/key/key-chain.service.js";
import { KeyUsageType } from "../../../../../crypto/key/types/key-usage-type.js";
import {
    EVENT_RECORDER,
    type EventRecorder,
    NO_EVENTS,
} from "../../../../../event-register/ports/event-recorder.js";
import type { SessionData as Session } from "../../../../../session/domain/session-data.js";
import type { IssuedStatusEntry } from "../../../../status-list/domain/issued-status-entry.js";
import type { WalletUnitReference } from "../../../../status-list/domain/wallet-unit-reference.js";
import { StatusListService } from "../../../../status-list/status-list.service.js";
import { signWithEvidence } from "../../application/sign-with-evidence.js";
import { signWithStatusEntry } from "../../application/sign-with-status-entry.js";
import {
    CREDENTIAL_SETTINGS,
    type CredentialSettings,
} from "../../credential-settings.js";
import type { CredentialConfiguration } from "../../domain/credential-configuration.js";
import type { AppliedIssuancePolicy } from "../../domain/credential-issuer-format.js";
import { effectiveCredentialLifetime } from "../../domain/credential-lifetime.js";
import { signingServiceCall } from "../../domain/credential-signing-failed.js";
import {
    hostedVctDocument,
    hostedVctUrl,
    subresourceIntegrity,
} from "../../domain/hosted-vct.js";
import {
    boundCredentialExpiry,
    maintenancePeriodEnd,
} from "../../domain/maintenance-period.js";
import { credentialExpiryWithinCertificate } from "../../domain/signing-certificate-coverage.js";
import { SdJwtTrustFormat } from "../../entities/credential.entity.js";
import { buildDisclosureFrame } from "../../utils/index.js";
import { roundedCredentialValidity } from "../credential-time.util.js";

export interface SdJwtVcIssueOptions {
    credentialConfiguration: CredentialConfiguration;
    /** The proven holder key; absent when the configuration needs no key proof. */
    holderCnf?: Jwk;
    session: Session;
    claims: Record<string, any>;
    federationEntityId?: string;
    federationTrustChain?: () => Promise<string[] | undefined>;
    issuanceSetId?: string;
    /** Wallet unit attestation that attested the holder key, if any. */
    walletUnit?: WalletUnitReference;
    /** The issuance policy, recorded with the credential's evidence. */
    issuancePolicy?: AppliedIssuancePolicy;
    /** Receives the status entry of the signed credential, if it has one. */
    issuedStatusEntries?: IssuedStatusEntry[];
    /** Credential lifetime the offer set; only shortens `lifeTime`. */
    offerLifetimeSeconds?: number;
}

/**
 * Service for issuing SD-JWT VC credentials.
 */
@Injectable()
export class SdjwtvcIssuerService {
    constructor(
        private readonly certService: CertService,
        @Inject(CREDENTIAL_SETTINGS)
        private readonly settings: CredentialSettings,
        private readonly statusListService: StatusListService,
        private readonly keyChainService: KeyChainService,
        @Inject(EVENT_RECORDER)
        private readonly events: EventRecorder = NO_EVENTS,
    ) {}

    /**
     * Issues an SD-JWT VC credential.
     * @param options - The issuance options (including optional federationEntityId for federation-based trust)
     * @returns The issued SD-JWT VC credential string
     */
    async issue(options: SdJwtVcIssueOptions): Promise<string> {
        const {
            credentialConfiguration,
            holderCnf,
            session,
            claims,
            federationEntityId,
            federationTrustChain,
            issuanceSetId,
            walletUnit,
        } = options;

        const certificate = await this.certService.find({
            tenantId: session.tenantId,
            type: KeyUsageType.Attestation,
            keyId: credentialConfiguration.keyChainId,
        });

        const signAlg = await this.keyChainService.getSigningAlg(
            session.tenantId,
            certificate.keyId,
        );
        const sdjwt = new SdJwtVcInstance({
            // Only the call to the KMS provider counts as a signing failure.
            signer: signingServiceCall(
                await this.keyChainService.signer(
                    session.tenantId,
                    certificate.keyId,
                ),
            ),
            signAlg,
            hasher: digest,
            hashAlg: "sha-256",
            saltGenerator: generateSalt,
            loadTypeMetadataFormat: true,
        });

        const lifetime = effectiveCredentialLifetime(
            credentialConfiguration,
            options.offerLifetimeSeconds,
        );
        const { issuedAt: iat, expiresAt } = roundedCredentialValidity(
            lifetime.seconds ?? 0,
        );
        // Set expiration time if a lifetime applies (the offer's or
        // lifeTime), ending before the status maintenance period of the
        // attestations the credential follows (which also gives one to a
        // credential without lifetime).
        const boundExp = boundCredentialExpiry(
            lifetime.seconds ? expiresAt : undefined,
            maintenancePeriodEnd(
                credentialConfiguration.revokeWithWalletUnit,
                walletUnit,
                session.walletInstanceStatus,
            ),
        );
        // Never valid after the signing certificate chain: a configured
        // lifetime that would outlive it is refused, an expiry derived from
        // the maintenance period is capped.
        const exp =
            boundExp === undefined
                ? undefined
                : credentialExpiryWithinCertificate(
                      boundExp,
                      this.certService.validityEnd(certificate),
                      {
                          configured: lifetime.seconds !== undefined,
                          keyChainId: certificate.keyId,
                      },
                  );

        // If key binding is enabled, include the JWK in the cnf
        let cnf: { jwk: Jwk } | undefined;
        if (credentialConfiguration.keyBinding) {
            // keyBinding makes requests carry a key proof (`requiresKeyProof`).
            if (!holderCnf) {
                throw new Error(
                    "A key-bound SD-JWT VC needs the holder key of a key proof",
                );
            }
            cnf = {
                jwk: holderCnf,
            };
        }

        const host = this.settings.publicUrl;
        // Built from the claims being issued: an element path (`null` or an
        // index) needs the elements of the issued array
        const disclosureFrame =
            buildDisclosureFrame(
                credentialConfiguration.fields as any,
                claims,
            ) ?? {};

        // A `vct` URI is used as configured. Type metadata EUDIPLO hosts is
        // pinned with `vct#integrity` (SD-JWT VC Section 3.2.2.2, ETSI TS
        // 119 472-1 EAA-5.2.1.2), the digest of the exact document the
        // endpoint serves, so a wallet notices a later change to it.
        const configuredVct = credentialConfiguration.vct;
        let vct: string;
        let vctIntegrity: string | undefined;
        if (typeof configuredVct === "string") {
            vct = configuredVct;
        } else {
            vct = hostedVctUrl(
                host,
                session.tenantId,
                credentialConfiguration.id,
            );
            // Without type metadata the endpoint serves nothing to pin.
            if (configuredVct) {
                vctIntegrity = subresourceIntegrity(
                    hostedVctDocument(configuredVct, vct),
                );
            }
        }

        // Federation is opt-in only; without a trust format, x5c is used.
        const trustFormat =
            credentialConfiguration.sdJwtTrustFormat ?? SdJwtTrustFormat.X5C;
        const useFederation =
            trustFormat === SdJwtTrustFormat.FEDERATION &&
            Boolean(federationEntityId);

        // Build issuer identifier
        const issuer = useFederation
            ? federationEntityId
            : `${host}/issuers/${session.tenantId}`;

        // Build header: include x5c only if not using federation
        const header: any = {
            alg: signAlg,
        };

        if (useFederation) {
            // A federation verifier looks the key up by kid in the
            // openid_credential_issuer metadata of the issuer's entity, which
            // publishes the public keys of all attestation key chains.
            header.kid = certificate.keyChain.activeJwk.kid;
            const trustChain = await federationTrustChain?.();
            if (trustChain?.length) header.trust_chain = trustChain;
        } else {
            // Include the presented chain for verification, excluding the
            // configured trust anchor certificate.
            header.x5c = this.certService.getCertChain(certificate);
            // x5u and x5t#S256 of the leaf, as the key chain sets them; x5c
            // stays, as HAIP 6.1.1 requires it.
            Object.assign(
                header,
                this.certService.credentialJoseHeaders(certificate, header.x5c),
            );
        }

        // If status management is enabled, create a status entry. Allocated
        // last, right before signing: a failed signing releases it.
        let status: { status: StatusClaim } | undefined;
        if (credentialConfiguration.statusManagement) {
            status = await this.statusListService.createEntry(
                session,
                credentialConfiguration.id,
                credentialConfiguration,
                issuanceSetId,
                walletUnit,
                exp === undefined ? undefined : new Date(exp * 1000),
                certificate.keyId,
            );
        }

        // A claim cannot supply `vct#integrity`: EUDIPLO only pins what it
        // hosts.
        const { "vct#integrity": _ignored, ...issuedClaims } = claims;
        const claimed = {
            iss: issuer,
            iat,
            exp,
            vct,
            cnf,
            ...issuedClaims,
        };
        // The validity period is expressed with `nbf` and `exp` (ETSI TS
        // 119 472-1 EAA-5.2.7.1); it starts at the issuance time, rounded
        // like `iat` so batch credentials stay unlinkable. Set after the
        // claims, so a claim cannot move it; `vct#integrity` only while the
        // claims left `vct` at the document it pins.
        const payload = {
            ...claimed,
            nbf: iat,
            ...(vctIntegrity && claimed.vct === vct
                ? { "vct#integrity": vctIntegrity }
                : {}),
            ...status,
        };
        const statusList = status?.status.status_list;
        return signWithStatusEntry(
            this.statusListService,
            session,
            statusList,
            options.issuedStatusEntries,
            () =>
                signWithEvidence(
                    this.events,
                    {
                        session,
                        credentialConfigurationId: credentialConfiguration.id,
                        format: "dc+sd-jwt",
                        configuration: credentialConfiguration,
                        configurationVersion:
                            credentialConfiguration.version ?? 1,
                        issuancePolicy: options.issuancePolicy,
                        lifetime,
                        payload,
                        statusList: statusList
                            ? { uri: statusList.uri, index: statusList.idx }
                            : undefined,
                        keyChainId: certificate.keyId,
                        kmsProvider: certificate.keyChain?.kmsProvider,
                        algorithm: signAlg,
                    },
                    () => sdjwt.issue(payload, disclosureFrame, { header }),
                ),
        );
    }
}
