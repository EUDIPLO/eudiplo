import {
    type CallHandler,
    type ExecutionContext,
    HttpException,
    HttpStatus,
    Injectable,
    type NestInterceptor,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { concatMap, from, map, type Observable, throwError } from "rxjs";
import { catchError } from "rxjs/operators";
import { httpStatusOf } from "../all-exceptions.filter.js";
import type { TokenPayload } from "../auth/token.decorator.js";
import { AccessAuditService } from "./access-audit.service.js";
import { AuditLogService } from "./audit-log.service.js";
import {
    type AuditedRequest,
    extractRequestMeta,
    resolveAuditActor,
    routeOf,
} from "./audit-log-context.util.js";
import {
    AUDITED_KEY,
    type AuditedSpec,
    NOT_CHANGED,
} from "./audited.decorator.js";

/**
 * Writes the audit entries of management API handlers:
 *
 * - handlers marked with `@Audited`: a change once it succeeded, a read of a
 *   session or its evidence whatever its outcome;
 * - a 401 or 403 a handler of an authenticated caller throws, such as a
 *   session of a configuration outside the client's limits, as
 *   `access_denied`. `RolesGuard` records the 403 of a missing role, which
 *   no interceptor sees.
 *
 * Requests without an access token, such as the wallet-facing and public
 * endpoints, are never recorded here.
 */
@Injectable()
export class AuditInterceptor implements NestInterceptor {
    constructor(
        private readonly reflector: Reflector,
        private readonly access: AccessAuditService,
        private readonly auditLog: AuditLogService,
    ) {}

    intercept(context: ExecutionContext, next: CallHandler): Observable<any> {
        // NOT_CHANGED never reaches the caller, whoever calls.
        const source = next.handle();
        const answer = source.pipe(
            map((result) => (result === NOT_CHANGED ? undefined : result)),
        );
        if (context.getType() !== "http") return answer;
        const request = context.switchToHttp().getRequest<AuditedRequest>();
        const tenantId = request.user?.entity?.id;
        if (!request.user || !tenantId) return answer;
        const user = request.user;

        const spec = this.reflector.get<AuditedSpec | undefined>(
            AUDITED_KEY,
            context.getHandler(),
        );
        let answered = false;
        return source.pipe(
            // Once, also for a stream: its first event answers the request.
            concatMap(async (result: unknown) => {
                if (result === NOT_CHANGED) {
                    answered = true;
                    return undefined;
                }
                if (!answered && spec) {
                    answered = true;
                    await this.recordSuccess(
                        spec,
                        request,
                        user,
                        tenantId,
                        result,
                    );
                }
                return result;
            }),
            catchError((error: unknown) =>
                from(
                    answered
                        ? Promise.resolve()
                        : this.recordFailure(
                              spec,
                              request,
                              user,
                              tenantId,
                              error,
                          ),
                ).pipe(concatMap(() => throwError(() => error))),
            ),
        );
    }

    private async recordSuccess(
        spec: AuditedSpec,
        request: AuditedRequest,
        user: TokenPayload,
        tenantId: string,
        result: unknown,
    ): Promise<void> {
        const objectId = objectIdOf(spec, request, result);
        if (spec.kind === "read") {
            await this.access.recordRead({
                tenantId,
                actionType: spec.actionType,
                actor: resolveAuditActor(user),
                sessionId: objectId,
                outcome: "allowed",
                requestMeta: extractRequestMeta(request),
            });
            return;
        }
        // The change is done: a failed write must not answer it with 500.
        await this.auditLog.recordSafely({
            tenantId,
            actionType: spec.actionType,
            actor: resolveAuditActor(user),
            changedFields:
                spec.fields ??
                (spec.bodyFields ? bodyFieldNames(request.body) : undefined),
            after: afterOf(spec, request, result, objectId),
            requestMeta: extractRequestMeta(request),
        });
    }

    private async recordFailure(
        spec: AuditedSpec | undefined,
        request: AuditedRequest,
        user: TokenPayload,
        tenantId: string,
        error: unknown,
    ): Promise<void> {
        const status = httpStatusOf(error);
        if (
            status === HttpStatus.UNAUTHORIZED ||
            status === HttpStatus.FORBIDDEN
        ) {
            await this.access.recordDenial({
                tenantId,
                actor: resolveAuditActor(user),
                status,
                method: request.method,
                route: routeOf(request),
                reason: reasonOf(error),
                requestMeta: extractRequestMeta(request),
            });
            return;
        }
        // A change that failed changed nothing; a read is recorded either way.
        if (spec?.kind !== "read") return;
        await this.access.recordRead({
            tenantId,
            actionType: spec.actionType,
            actor: resolveAuditActor(user),
            sessionId: objectIdOf(spec, request, undefined),
            outcome: status === HttpStatus.NOT_FOUND ? "not_found" : "failed",
            status,
            requestMeta: extractRequestMeta(request),
        });
    }
}

function objectIdOf(
    spec: AuditedSpec,
    request: AuditedRequest,
    result: unknown,
): string | undefined {
    const params = request.params ?? {};
    const id = spec.objectId
        ? spec.objectId({
              params,
              query: request.query ?? {},
              body: request.body,
              result,
          })
        : params.id;
    return typeof id === "string" && id.length > 0 ? id : undefined;
}

function afterOf(
    spec: AuditedSpec,
    request: AuditedRequest,
    result: unknown,
    objectId: string | undefined,
): Record<string, unknown> | undefined {
    const after: Record<string, unknown> = {
        ...(objectId ? { id: objectId } : {}),
        ...spec.details?.({
            params: request.params ?? {},
            query: request.query ?? {},
            body: request.body,
            result,
        }),
    };
    return Object.keys(after).length > 0 ? after : undefined;
}

/** The most body field names an entry records, and their longest length. */
const MAX_FIELDS = 50;
const MAX_FIELD_LENGTH = 100;

/**
 * The top-level field names of a JSON object body, sorted. The raw body can
 * hold keys validation drops, so their number and length are capped.
 */
function bodyFieldNames(body: unknown): string[] | undefined {
    if (!body || typeof body !== "object" || Array.isArray(body)) {
        return undefined;
    }
    return Object.keys(body)
        .sort((a, b) => a.localeCompare(b))
        .slice(0, MAX_FIELDS)
        .map((field) => field.slice(0, MAX_FIELD_LENGTH));
}

function reasonOf(error: unknown): string {
    if (error instanceof HttpException) {
        const response = error.getResponse();
        if (typeof response === "string") return response;
        const message = (response as { message?: unknown }).message;
        if (typeof message === "string") return message;
        if (Array.isArray(message)) return message.join("; ");
    }
    return error instanceof Error ? error.message : "Refused";
}
