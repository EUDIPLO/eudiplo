import type { TokenPayload } from "./token.decorator.js";

/**
 * Checks the access token of a request. JwtAuthGuard depends on this class
 * and not on JwtStrategy: every secured controller imports the guard, and
 * the strategy's imports lead back to those controllers' modules and
 * entities, a cycle the compiled ES modules fail to start with.
 */
export abstract class AccessTokenAuthenticator {
    /**
     * The caller a request's `Authorization` header stands for. Throws
     * UnauthorizedException when the token is missing or refused; other
     * errors, such as a failed client lookup, pass through.
     */
    abstract authenticate(
        authorization: string | undefined,
    ): Promise<TokenPayload>;
}
