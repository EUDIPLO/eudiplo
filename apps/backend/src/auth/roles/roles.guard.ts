import {
    CanActivate,
    ExecutionContext,
    Injectable,
    Optional,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { AccessAuditService } from "../../audit-log/access-audit.service.js";
import {
    type AuditedRequest,
    extractRequestMeta,
    resolveAuditActor,
    routeOf,
} from "../../audit-log/audit-log-context.util.js";
import {
    meetsRoleRequirement,
    ROLES_KEY,
    RoleRequirement,
} from "./roles.decorator.js";

@Injectable()
export class RolesGuard implements CanActivate {
    constructor(
        private readonly reflector: Reflector,
        // Absent in tests that build the guard without the audit log.
        @Optional() private readonly accessAudit?: AccessAuditService,
    ) {}

    canActivate(context: ExecutionContext): boolean | Promise<boolean> {
        // A handler's requirement replaces the controller's, roles and match together.
        const requirement = this.reflector.getAllAndOverride<RoleRequirement>(
            ROLES_KEY,
            [context.getHandler(), context.getClass()],
        );
        if (!requirement) {
            return true;
        }
        const request = context.switchToHttp().getRequest<AuditedRequest>();
        const { user } = request;
        const allowed = meetsRoleRequirement(requirement, user?.roles);
        const tenantId = user?.entity?.id;
        if (allowed || !this.accessAudit || !user || !tenantId) {
            return allowed;
        }
        // Nest answers 403 for `false`.
        return this.accessAudit
            .recordDenial({
                tenantId,
                actor: resolveAuditActor(user),
                status: 403,
                method: request.method,
                route: routeOf(request),
                reason: `Missing role: ${requirement.match === "all" ? "all of" : "one of"} ${requirement.roles.join(", ")}`,
                requestMeta: extractRequestMeta(request),
            })
            .then(() => false);
    }
}
