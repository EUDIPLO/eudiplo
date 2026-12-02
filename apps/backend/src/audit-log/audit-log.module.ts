import { Global, Module } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { APP_INTERCEPTOR } from "@nestjs/core";
import { TypeOrmModule } from "@nestjs/typeorm";
import {
    AccessAuditService,
    AUDIT_LOG_SETTINGS,
    type AuditLogSettings,
} from "./access-audit.service.js";
import { AuditInterceptor } from "./audit.interceptor.js";
import { AuditLogController } from "./audit-log.controller.js";
import { AuditLogService } from "./audit-log.service.js";
import { AuditLogEntity } from "./entities/audit-log.entity.js";

/**
 * Global, so that `RolesGuard`, which every module's `@Secured` controllers
 * instantiate, can record refused requests.
 */
@Global()
@Module({
    imports: [TypeOrmModule.forFeature([AuditLogEntity])],
    controllers: [AuditLogController],
    providers: [
        AuditLogService,
        AccessAuditService,
        {
            provide: AUDIT_LOG_SETTINGS,
            inject: [ConfigService],
            useFactory: (config: ConfigService): AuditLogSettings => ({
                reads: config.get<boolean>("AUDIT_LOG_READS", false) === true,
                denials:
                    config.get<boolean>("AUDIT_LOG_DENIALS", true) !== false,
            }),
        },
        { provide: APP_INTERCEPTOR, useClass: AuditInterceptor },
    ],
    exports: [AuditLogService, AccessAuditService],
})
export class AuditLogModule {}
