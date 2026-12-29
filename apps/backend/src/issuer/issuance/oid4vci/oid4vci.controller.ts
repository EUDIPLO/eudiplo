import {
    Body,
    Controller,
    Header,
    HttpCode,
    HttpException,
    HttpStatus,
    Param,
    Post,
    Req,
    Res,
} from "@nestjs/common";
import {
    ApiBody,
    ApiConsumes,
    ApiParam,
    ApiResponse,
    ApiTags,
} from "@nestjs/swagger";
import {
    Oauth2ResourceUnauthorizedError,
    Oauth2ServerErrorResponseError,
} from "@openid4vc/oauth2";
import type {
    CreateCredentialResponseReturn,
    CredentialResponse,
    DeferredCredentialResponse,
} from "@openid4vc/openid4vci";
import type { Request, Response } from "express";
import {
    CredentialNotificationNotFound,
    InvalidCredentialNotificationRequest,
} from "./application/record-credential-notification.js";
import { DeferredCredentialRequestDto } from "./dto/deferred-credential-request.dto.js";
import { NotificationRequestDto } from "./dto/notification-request.dto.js";
import {
    CredentialIssuerServerError,
    CredentialRequestException,
    sanitizeErrorDescription,
} from "./exceptions/index.js";
import { NonceService } from "./nonce.service.js";
import { Oid4vciService } from "./oid4vci.service.js";
import type { Oid4vciRequestContext } from "./request-context.js";

/** Upper bound for an encrypted request body that no body parser read. */
const MAX_ENCRYPTED_REQUEST_BYTES = 10 * 1024 * 1024;

/** The unparsed encrypted request body exceeds the limit. */
class EncryptedRequestTooLarge extends Error {
    constructor() {
        super("Encrypted credential request body is too large");
    }
}

/**
 * Controller for handling OID4VCI (OpenID for Verifiable Credential Issuance) requests.
 */
@ApiTags("OID4VCI")
@ApiParam({ name: "tenantId", required: true })
@Controller("issuers/:tenantId/vci")
export class Oid4vciController {
    constructor(
        private readonly oid4vciService: Oid4vciService,
        private readonly nonceService: NonceService,
    ) {}

    /**
     * Endpoint to issue credentials
     * @param req
     * @param res
     * @param tenantId
     * @returns
     */
    @Post("credential")
    @HttpCode(HttpStatus.OK)
    async credential(
        @Req() req: Request,
        @Res({ passthrough: true }) res: Response,
        @Param("tenantId") tenantId: string,
    ): Promise<CredentialResponse | DeferredCredentialResponse | string> {
        const requestContext = await this.toRequestContext(req);
        return this.oid4vciService.getCredential(requestContext, tenantId).then(
            (result) => {
                // A deferral, plain or encrypted: accepted, not issued.
                if ("transaction_id" in result && result.transaction_id) {
                    res.status(HttpStatus.ACCEPTED);
                    return result;
                }
                const credentialResult =
                    result as CreateCredentialResponseReturn;
                if (credentialResult.credentialResponse.transaction_id)
                    res.status(HttpStatus.ACCEPTED);

                // If the response is encrypted, return the JWE string directly
                // See: https://openid.net/specs/openid-4-verifiable-credential-issuance-1_0.html#name-credential-response
                if (credentialResult.credentialResponseJwt) {
                    res.setHeader("Content-Type", "application/jwt");
                    return credentialResult.credentialResponseJwt;
                }

                return credentialResult.credentialResponse;
            },
            (err) => {
                // Re-throw if already a spec-compliant CredentialRequestException
                // ... or the issuer's own failure, such as a failed signing
                // call, which the wallet may send again.
                if (
                    err instanceof CredentialRequestException ||
                    err instanceof CredentialIssuerServerError
                ) {
                    throw err;
                }
                // A decryption failure on the issuer's side (key lookup or
                // import, KMS) is not the wallet's error; it stays a server
                // error, as at the deferred credential endpoint.
                if (
                    err instanceof Oauth2ServerErrorResponseError &&
                    err.status >= 500
                ) {
                    throw err;
                }

                const resourceAuthError = toResourceAuthError(err, res);
                if (resourceAuthError) throw resourceAuthError;

                // Wrap other errors according to OID4VCI spec Section 8.3.1.2
                throw new CredentialRequestException(
                    "invalid_credential_request",
                    err.message,
                );
            },
        );
    }

    private async toRequestContext(
        req: Request,
    ): Promise<Oid4vciRequestContext> {
        const rawBody = req.body as
            | Record<string, unknown>
            | string
            | undefined;
        const contentType = (req.headers["content-type"] ?? "").toLowerCase();
        const isJwtContentType =
            contentType.startsWith("application/jwt") ||
            contentType.startsWith(
                "application/openid4vci-credential-request+jwt",
            );

        let body = rawBody;
        if (isJwtContentType || typeof rawBody === "string") {
            if (typeof rawBody !== "string") {
                try {
                    body = await new Promise<string>((resolve, reject) => {
                        const chunks: Buffer[] = [];
                        let size = 0;
                        req.on("data", (chunk: Buffer) => {
                            size += chunk.length;
                            // Same limit as the body parsers in bootstrap.ts.
                            if (size > MAX_ENCRYPTED_REQUEST_BYTES) {
                                req.destroy();
                                reject(new EncryptedRequestTooLarge());
                                return;
                            }
                            chunks.push(chunk);
                        });
                        req.on("end", () =>
                            resolve(Buffer.concat(chunks).toString("utf8")),
                        );
                        req.on("error", reject);
                    });
                } catch (error) {
                    throw new CredentialRequestException(
                        "invalid_encryption_parameters",
                        error instanceof EncryptedRequestTooLarge
                            ? error.message
                            : "Failed to read encrypted credential request body",
                    );
                }
                if (!body) {
                    throw new CredentialRequestException(
                        "invalid_encryption_parameters",
                        "Encrypted credential request body is empty",
                    );
                }
            }
        }

        return {
            body,
            contentType,
            headers: req.headers,
            method: req.method,
            url: req.url,
        };
    }

    /**
     * Deferred Credential Endpoint
     *
     * According to OID4VCI Section 9, this endpoint is used by the wallet to poll
     * for credentials that were not immediately available. Like the credential
     * endpoint, it accepts an encrypted request (`application/jwt`) and
     * encrypts the response when the request carries
     * `credential_response_encryption`.
     *
     * @param req The request
     * @param tenantId The tenant ID
     * @returns The credential response if ready (HTTP 200), or the
     * `transaction_id` and `interval` of a pending transaction (HTTP 202)
     */
    @Post("deferred_credential")
    @HttpCode(HttpStatus.OK)
    @ApiConsumes("application/json", "application/jwt")
    @ApiBody({
        type: DeferredCredentialRequestDto,
        description:
            "The deferred credential request as JSON, or as a JWE (`application/jwt`) encrypted to the key in `credential_request_encryption` of the issuer metadata.",
    })
    @ApiResponse({
        status: 200,
        description:
            "The credential as JSON, or as a JWE (`application/jwt`) when the encrypted request carries `credential_response_encryption`.",
        content: {
            "application/json": {},
            "application/jwt": { schema: { type: "string" } },
        },
    })
    @ApiResponse({
        status: 202,
        description:
            "The credential is not ready yet: `transaction_id` and `interval` (seconds to wait before the next request), as JSON or as a JWE (`application/jwt`) when the encrypted request carries `credential_response_encryption`.",
        content: {
            "application/json": {},
            "application/jwt": { schema: { type: "string" } },
        },
    })
    @ApiResponse({
        status: 400,
        description:
            "OAuth error: `invalid_transaction_id` (unknown, expired or already used), `credential_request_denied` (the issuer can no longer issue the credential; stop polling), `invalid_credential_request` or `invalid_encryption_parameters`.",
    })
    async deferredCredential(
        @Req() req: Request,
        @Param("tenantId") tenantId: string,
        @Res({ passthrough: true }) res: Response,
    ): Promise<DeferredCredentialResponse | string> {
        const requestContext = await this.toRequestContext(req);
        return this.oid4vciService
            .getDeferredCredential(requestContext, tenantId)
            .then(
                (result) => {
                    if (result.pending) res.status(HttpStatus.ACCEPTED);
                    if (result.deferredCredentialResponseJwt) {
                        res.setHeader("Content-Type", "application/jwt");
                        return result.deferredCredentialResponseJwt;
                    }
                    return result.deferredCredentialResponse;
                },
                (err) => {
                    throw toResourceAuthError(err, res) ?? err;
                },
            );
    }

    /**
     * Notification endpoint
     * @param body
     * @returns
     */
    @Post("notification")
    @ApiBody({ type: NotificationRequestDto })
    notifications(
        // Validated after the access token, with the notification's own
        // error code (OID4VCI 1.0 Section 11.3), not by the global pipe.
        @Body() body: Record<string, unknown>,
        @Req() req: Request,
        @Param("tenantId") tenantId: string,
        @Res({ passthrough: true }) res: Response,
    ) {
        return this.oid4vciService
            .handleNotification(
                {
                    body: req.body,
                    contentType: req.headers["content-type"] ?? "",
                    headers: req.headers,
                    method: req.method,
                    url: req.url,
                },
                body,
                tenantId,
            )
            .catch((err) => {
                // OID4VCI Section 11.3 Notification Error Response
                if (err instanceof InvalidCredentialNotificationRequest) {
                    throw new HttpException(
                        {
                            error: "invalid_notification_request",
                            error_description: err.message,
                        },
                        HttpStatus.BAD_REQUEST,
                    );
                }
                if (err instanceof CredentialNotificationNotFound) {
                    throw new HttpException(
                        {
                            error: "invalid_notification_id",
                            error_description:
                                "The notification_id is invalid or does not belong to the access token",
                        },
                        HttpStatus.BAD_REQUEST,
                    );
                }
                throw toResourceAuthError(err, res) ?? err;
            });
    }

    @Post("nonce")
    @HttpCode(HttpStatus.OK)
    @Header("Cache-Control", "no-store")
    nonce(@Param("tenantId") tenantId: string) {
        //TODO: maybe also add it into the header, see https://openid.net/specs/openid-4-verifiable-credential-issuance-1_0.html#name-nonce-response
        return this.nonceService.issue(tenantId).then((nonce) => ({
            c_nonce: nonce,
        }));
    }
}

/**
 * Map an access-token or DPoP failure of a protected resource request to
 * RFC 6750 Section 3 and RFC 9449 Section 7.1: 401 with the challenge of the
 * failure in `WWW-Authenticate`, so that a wallet can tell a refused DPoP
 * proof (`invalid_dpop_proof`) from a refused token (`invalid_token`).
 * The library's descriptions can have several lines and quotes; both the body
 * and the header get only the characters RFC 6750 Section 3 allows.
 * Returns undefined for other errors.
 */
function toResourceAuthError(
    err: unknown,
    res: Response,
): HttpException | undefined {
    if (!(err instanceof Oauth2ResourceUnauthorizedError)) return undefined;
    // The challenge of the failure; a request without a usable
    // Authorization header has only the accepted schemes.
    const challenges = err.wwwAuthenticateHeaders.map((challenge) => ({
        ...challenge,
        error_description:
            sanitizeErrorDescription(challenge.error_description ?? "") ||
            undefined,
    }));
    const failed = challenges.find((challenge) => challenge.error);
    res.setHeader(
        "WWW-Authenticate",
        new Oauth2ResourceUnauthorizedError(
            undefined,
            challenges,
        ).toHeaderValue(),
    );
    return new HttpException(
        {
            error: failed?.error ?? "invalid_token",
            error_description:
                failed?.error_description ??
                "The request has no valid access token",
        },
        HttpStatus.UNAUTHORIZED,
    );
}
