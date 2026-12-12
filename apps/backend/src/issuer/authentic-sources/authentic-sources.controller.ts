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
