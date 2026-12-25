import {
    Controller,
    Get,
    Headers,
    HttpStatus,
    Inject,
    Logger,
    Param,
    Query,
    Res,
} from "@nestjs/common";
import { ApiExcludeController } from "@nestjs/swagger";
import type { Response } from "express";
import { readCookie } from "../../verifier/oidc-provider/oidc-http.util.js";
import { CompleteAuthenticSourceAuthorization } from "./application/complete-authentic-source-authorization.js";
import {
    AUTHENTIC_SOURCE_CALLBACK_URL,
    type AuthenticSourceCallbackUrl,
} from "./authentic-source-callback-url.js";
import {
    AUTHENTIC_SOURCE_ISSUER,
    type AuthenticSourceIssuer,
} from "./authentic-source-issuer.js";
import {
    AuthenticSourceAuthorizationFailed,
    authenticSourceCookieName,
    walletReturnUrl,
} from "./domain/authentic-source-authorization.js";

function escapeHtml(value: string): string {
    return value.replace(
        /[&<>"']/g,
        (c) =>
            ({
                "&": "&amp;",
                "<": "&lt;",
                ">": "&gt;",
                '"': "&quot;",
                "'": "&#39;",
            })[c] ?? c,
    );
}

function query(value: unknown): string | undefined {
    return typeof value === "string" ? value : undefined;
}

/** The `error_description` a wallet gets when the step fails. */
const WALLET_ERROR_DESCRIPTION =
    "The sign-in at the authentic source did not complete";

/**
 * Redirection endpoint of the authentic source authorization step: the
 * authorization server of the authentic source sends the person's browser
 * back here (ETSI TS 119 478 clause 6.1.3).
 */
@ApiExcludeController()
@Controller("issuers/:tenantId/authorize/authentic-sources")
export class AuthenticSourcesController {
    private readonly logger = new Logger(AuthenticSourcesController.name);

    constructor(
        private readonly complete: CompleteAuthenticSourceAuthorization,
        @Inject(AUTHENTIC_SOURCE_CALLBACK_URL)
        private readonly callbackUrl: AuthenticSourceCallbackUrl,
        @Inject(AUTHENTIC_SOURCE_ISSUER)
        private readonly issuer: AuthenticSourceIssuer,
    ) {}

    @Get("callback")
    async callback(
        @Param("tenantId") tenantId: string,
        @Query() params: Record<string, unknown>,
        @Headers("cookie") cookie: string | undefined,
        @Res() res: Response,
    ): Promise<void> {
        const state = query(params.state);
        const cookieName = state ? authenticSourceCookieName(state) : undefined;
        if (cookieName) {
            res.clearCookie(cookieName, {
                path: new URL(this.callbackUrl(tenantId)).pathname,
            });
        }
        res.set("Cache-Control", "no-store");
        try {
            const walletReturn = await this.complete.execute({
                tenantId,
                state,
                code: query(params.code),
                error: query(params.error),
                iss: query(params.iss),
                browserSecret: cookieName
                    ? readCookie(cookie, cookieName)
                    : undefined,
            });
            const location = walletReturnUrl(
                walletReturn,
                this.issuer(tenantId),
            );
            if (location) {
                res.redirect(HttpStatus.SEE_OTHER, location);
                return;
            }
            this.page(
                res,
                HttpStatus.OK,
                "Authorization completed. You can return to your wallet.",
            );
        } catch (error) {
            if (error instanceof AuthenticSourceAuthorizationFailed) {
                // Once the wallet is known, it gets the error (RFC 6749
                // Section 4.1.2.1); the person's browser goes back to it.
                // The reason can hold text from the authentic source, so the
                // wallet gets a fixed description; the logs have it.
                this.logger.warn(failureLogLine(tenantId, error));
                const location = error.walletReturn
                    ? walletReturnUrl(
                          error.walletReturn,
                          this.issuer(tenantId),
                          {
                              error: error.walletError,
                              error_description: WALLET_ERROR_DESCRIPTION,
                          },
                      )
                    : undefined;
                if (location) {
                    res.redirect(HttpStatus.SEE_OTHER, location);
                    return;
                }
                this.page(res, HttpStatus.BAD_REQUEST, error.message);
                return;
            }
            this.logger.error(
                `Authentic source callback failed: ${error instanceof Error ? error.message : String(error)}`,
            );
            this.page(
                res,
                HttpStatus.INTERNAL_SERVER_ERROR,
                "The authorization could not be completed.",
            );
        }
    }

    private page(res: Response, status: number, message: string): void {
        res.status(status)
            .type("html")
            .set("Content-Security-Policy", "default-src 'none'")
            .send(
                `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Authorization</title></head><body><p>${escapeHtml(message)}</p></body></html>`,
            );
    }
}

/**
 * The failure for the server log. Of the cause only its message: the error
 * of a client library can carry the request with its credentials.
 */
function failureLogLine(
    tenantId: string,
    error: AuthenticSourceAuthorizationFailed,
): string {
    const { authorization, cause } = error;
    return [
        `[${tenantId}] Sign-in at an authentic source failed: error=${JSON.stringify(error.message)}`,
        ...(authorization
            ? [
                  `sessionId=${authorization.sessionId}`,
                  `authenticSourceId=${authorization.sourceId}`,
              ]
            : []),
        ...(cause
            ? [
                  `cause=${JSON.stringify(cause instanceof Error ? cause.message : String(cause))}`,
              ]
            : []),
    ].join(", ");
}
