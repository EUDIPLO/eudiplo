import { Module } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { TypeOrmModule } from "@nestjs/typeorm";
import { SessionLogEntry } from "../entities/session-log-entry.entity.js";
import { RegisterEventSessionLog } from "./register-event-session-log.js";
import { SessionLogStoreService } from "./session-log-store.service.js";
import { SessionLoggerService } from "./session-logger.service.js";
import { SESSION_LOGGING_SETTINGS } from "./session-logging-settings.js";

/**
 * Owns session-scoped protocol logging.
 *
 * `SessionLoggerService` persists to the database and logs via PinoLogger
 * (exported to Loki via OpenTelemetry); `RegisterEventSessionLog` feeds it the
 * steps recorded in the event register.
 */
@Module({
    imports: [TypeOrmModule.forFeature([SessionLogEntry])],
    providers: [
        SessionLogStoreService,
        {
            provide: SESSION_LOGGING_SETTINGS,
            inject: [ConfigService],
            useFactory: (config: ConfigService) => ({
                enabled: config.getOrThrow<boolean>(
                    "LOG_ENABLE_SESSION_LOGGER",
                ),
                storeMode: config.getOrThrow("LOG_SESSION_STORE"),
            }),
        },
        SessionLoggerService,
        RegisterEventSessionLog,
    ],
    exports: [SessionLoggerService, SessionLogStoreService],
})
export class SessionLoggingModule {}
