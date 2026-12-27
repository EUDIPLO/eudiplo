import { HttpStatus, Injectable, Logger } from "@nestjs/common";
import {
    type CertificateInfo,
    CertService,
} from "../../../../crypto/key/cert/cert.service.js";
import { KeyChainService } from "../../../../crypto/key/key-chain.service.js";
import { KeyUsageType } from "../../../../crypto/key/types/key-usage-type.js";
import { MediaType } from "../../../../shared/utils/media-type/media-type.enum.js";
import { IssuanceConfigurationNotFound } from "../../../configuration/issuance/domain/issuance-configuration.js";
import {
    type SignedMetadataSettings,
    signedMetadataKeyChainRefusal,
    signsMetadata,
} from "../../../configuration/issuance/domain/signed-metadata.js";
import { IssuanceService } from "../../../configuration/issuance/issuance.service.js";
import { BuildIssuerMetadata } from "../application/build-issuer-metadata.js";
import { AuthorizationServersService } from "../authorization/authorization-servers/authorization-servers.service.js";
import { AuthorizeService } from "../authorization/authorize/authorize.service.js";
import { ChainedAsService } from "../authorization/chained-as/chained-as.service.js";
import { builtInAccessTokenSettings } from "../authorization/domain/token-grant-rules.js";
import {
    SIGNED_METADATA_TYP,
    signedMetadataPayload,
    signedMetadataX5c,
} from "../domain/signed-metadata-jwt.js";
import { WellKnownException } from "../exceptions/index.js";
import { Oid4vciSdkFactory } from "../oid4vci-sdk.factory.js";
import { CredentialIssuerMetadataDto } from "./dto/credential-issuer-metadata.dto.js";
import { EC_Public, JwksResponseDto } from "./dto/jwks-response.dto.js";

/** The Credential Issuer metadata and the media type it is served as. */
export type IssuerMetadataResponse =
    | {
          mediaType: MediaType.APPLICATION_JSON;
          body: CredentialIssuerMetadataDto;
      }
    | { mediaType: MediaType.APPLICATION_JWT; body: string };

/**
 * Service to handle well-known endpoints and metadata retrieval.
 */
@Injectable()
export class WellKnownService {
    private readonly logger = new Logger(WellKnownService.name);

    /**
     * Constructor for WellKnownService.
     * @param buildIssuerMetadata
     * @param certService
     * @param authorizeService
     */
    constructor(
        private readonly buildIssuerMetadata: BuildIssuerMetadata,
        private readonly sdk: Oid4vciSdkFactory,
        private readonly certService: CertService,
        public readonly keyChainService: KeyChainService,
        private readonly authorizeService: AuthorizeService,
        private readonly authorizationServersService: AuthorizationServersService,
        private readonly chainedAsService: ChainedAsService,
        private readonly issuanceService: IssuanceService,
    ) {}

    /**
     * The error a well-known endpoint answers with. A `WellKnownException`
     * passes as is. A tenant without Issuer Settings does not issue, so it has
     * no metadata: 404. Everything else, including a missing key chain or
     * another not-found error behind an issuing tenant's config, is a broken
     * setup: 500. Anyone can call these endpoints, so only the log has the
     * reason, which can name KMS providers, hosts or key chains.
     */
    private failure(what: string, error: unknown): WellKnownException {
        if (error instanceof WellKnownException) {
            return error;
        }
        if (error instanceof IssuanceConfigurationNotFound) {
            return new WellKnownException(
                `${what}: ${error.message}`,
                HttpStatus.NOT_FOUND,
            );
        }
        this.logger.error(what, error);
        return new WellKnownException(what, HttpStatus.INTERNAL_SERVER_ERROR);
    }

    /**
     * The Credential Issuer metadata of a tenant (OpenID4VCI 1.0 Section
     * 12.2.2): a signed JWT (`application/jwt`) when the wallet asks for one
     * and `signedMetadata.enabled` of the issuance configuration is not
     * `false`, else the unsigned JSON document (`application/json`), which
     * every issuer must offer.
     * @param tenantId
     * When signing fails and the request also accepts JSON, the unsigned
     * metadata is served instead (Section 12.2.2 requires it to be available)
     * and the log says why.
     * @param wantsJwt whether the request prefers `application/jwt`
     * @param acceptsJson whether the request also accepts `application/json`
     */
    async getIssuerMetadata(
        tenantId: string,
        wantsJwt: boolean,
        acceptsJson = false,
    ): Promise<IssuerMetadataResponse> {
        try {
            const metadata = (
                await this.buildIssuerMetadata.execute(
                    tenantId,
                    this.sdk.issuer(tenantId),
                )
            ).credentialIssuer as unknown as CredentialIssuerMetadataDto;

            const settings = wantsJwt
                ? ((
                      await this.issuanceService.getIssuanceConfiguration(
                          tenantId,
                      )
                  ).signedMetadata ?? {})
                : undefined;
            if (!settings || !signsMetadata(settings)) {
                return {
                    mediaType: MediaType.APPLICATION_JSON,
                    body: metadata,
                };
            }
            let jwt: string;
            try {
                jwt = await this.signMetadata(tenantId, metadata, settings);
            } catch (error) {
                if (!acceptsJson) throw error;
                this.logger.warn(
                    `[${tenantId}] Serving unsigned issuer metadata, as signing failed: ${error instanceof Error ? error.message : String(error)}`,
                );
                return {
                    mediaType: MediaType.APPLICATION_JSON,
                    body: metadata,
                };
            }
            return { mediaType: MediaType.APPLICATION_JWT, body: jwt };
        } catch (error) {
            throw this.failure(
                `Failed to retrieve issuer metadata for tenant ${tenantId}`,
                error,
            );
        }
    }

    /**
     * Signs the metadata (OpenID4VCI 1.0 Section 12.2.3) with the access key
     * chain `signedMetadata.keyChainId` names, else with the tenant's default
     * access key chain, its certificate chain without the trust anchor in
     * `x5c` (HAIP 1.0 Section 4.1). A named key chain is checked again, as it
     * can have changed since the configuration was saved.
     */
    private async signMetadata(
        tenantId: string,
        metadata: CredentialIssuerMetadataDto,
        settings: SignedMetadataSettings,
    ): Promise<string> {
        const cert = settings.keyChainId
            ? await this.namedSigningCertificate(tenantId, settings.keyChainId)
            : await this.certService.find({
                  tenantId,
                  type: KeyUsageType.Access,
              });
        return this.keyChainService.signJWT(
            signedMetadataPayload(
                metadata,
                new Date(),
                settings.lifetimeSeconds,
            ),
            {
                typ: SIGNED_METADATA_TYP,
                x5c: signedMetadataX5c(this.certService.getCertChain(cert)),
            },
            tenantId,
            cert.keyId,
        );
    }

    /**
     * The certificate of the key chain `signedMetadata.keyChainId` names,
     * when it is still an access key chain with a valid, CA-issued
     * certificate. Wallets see the error, so only the log names the key
     * chain and the reason.
     */
    private async namedSigningCertificate(
        tenantId: string,
        keyChainId: string,
    ): Promise<CertificateInfo> {
        const unusable = (reason: string) => {
            this.logger.warn(
                `[${tenantId}] Cannot sign the issuer metadata with key chain ${JSON.stringify(keyChainId)}: ${reason} Change signedMetadata.keyChainId of the issuance configuration.`,
            );
            return new Error("The key chain for signed metadata is not usable");
        };
        let cert: CertificateInfo;
        try {
            // Also checks that the certificate is currently valid.
            cert = await this.certService.find({
                tenantId,
                type: KeyUsageType.Access,
                keyId: keyChainId,
            });
        } catch (error) {
            throw unusable(
                error instanceof Error ? error.message : String(error),
            );
        }
        const refusal = signedMetadataKeyChainRefusal(
            keyChainId,
            cert.keyChain,
        );
        if (refusal) throw unusable(refusal);
        return cert;
    }

    /**
     * Returns the OAuth 2.0 Authorization Server metadata for a given tenant.
     * @returns
     */
    async getAuthzMetadata(tenantId: string) {
        try {
            return await this.authorizeService.authzMetadata(tenantId);
        } catch (error) {
            throw this.failure(
                `Failed to retrieve authorization server metadata for tenant ${tenantId}`,
                error,
            );
        }
    }

    /**
     * Returns the JSON Web Key Set (JWKS) for a given tenant: the keys of
     * the key chain of the built-in authorization server, the
     * previous one only while tokens it signed can still be valid.
     * @returns
     */
    async getJwks(tenantId: string): Promise<JwksResponseDto> {
        try {
            const issuanceConfig =
                await this.issuanceService.getIssuanceConfiguration(tenantId);
            const { signingKeyId, lifetimeSeconds } =
                builtInAccessTokenSettings(issuanceConfig);

            const keys =
                await this.keyChainService.getAccessTokenVerificationKeys(
                    tenantId,
                    signingKeyId,
                    lifetimeSeconds,
                );

            return { keys: keys as EC_Public[] };
        } catch (error) {
            throw this.failure(
                `Failed to retrieve JWKS for tenant ${tenantId}`,
                error,
            );
        }
    }

    /**
     * Returns the OAuth 2.0 Authorization Server metadata for the Chained AS.
     * This supports the RFC 8414 alternative discovery path format:
     * `/.well-known/oauth-authorization-server/:tenantId/chained-as`
     * @param tenantId
     * @returns
     */
    async getChainedAsMetadata(
        tenantId: string,
    ): Promise<Record<string, unknown>> {
        try {
            return await this.chainedAsService.getMetadata(tenantId);
        } catch (error) {
            throw this.failure(
                `Failed to retrieve Chained AS metadata for tenant ${tenantId}`,
                error,
            );
        }
    }

    /**
     * Returns the JSON Web Key Set (JWKS) for the Chained Authorization Server.
     * @param tenantId
     * @returns
     */
    async getChainedAsJwks(
        tenantId: string,
    ): Promise<{ keys: Record<string, unknown>[] }> {
        try {
            return await this.chainedAsService.getJwks(tenantId);
        } catch (error) {
            throw this.failure(
                `Failed to retrieve Chained AS JWKS for tenant ${tenantId}`,
                error,
            );
        }
    }

    async getManagedAuthorizationServerMetadata(
        tenantId: string,
        authorizationServerId: string,
    ): Promise<Record<string, unknown>> {
        try {
            return await this.authorizationServersService.getMetadata(
                tenantId,
                authorizationServerId,
            );
        } catch (error) {
            throw this.failure(
                `Failed to retrieve managed authorization server metadata for tenant ${tenantId}`,
                error,
            );
        }
    }

    async getManagedAuthorizationServerJwks(
        tenantId: string,
        authorizationServerId: string,
    ): Promise<{ keys: Record<string, unknown>[] }> {
        try {
            return await this.authorizationServersService.getJwks(
                tenantId,
                authorizationServerId,
            );
        } catch (error) {
            throw this.failure(
                `Failed to retrieve managed authorization server JWKS for tenant ${tenantId}`,
                error,
            );
        }
    }
}
