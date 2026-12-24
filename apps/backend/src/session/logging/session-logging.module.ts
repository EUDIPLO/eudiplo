import { Module } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { TypeOrmModule } from "@nestjs/typeorm";
import { SessionLogEntry } from "../entities/session-log-entry.entity.js";
import { RegisterEventSessionLog } from "./register-event-session-log.js";
import { SessionLogStoreService } from "./session-log-store.service.js";
import { SessionLoggerService } from "./session-logger.service.js";
import {
    SESSION_LOGGING_SETTINGS,
    type SessionLoggingSettings,
} from "./session-logging-settings.js";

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
            useFactory: (config: ConfigService): SessionLoggingSettings => {
                const enabled = config.getOrThrow<boolean>(
                    "LOG_ENABLE_SESSION_LOGGER",
                );
                return {
                    enabled,
                    storeMode: enabled
                        ? config.getOrThrow("LOG_SESSION_STORE")
                        : "off",
                };
            },
        },
        SessionLoggerService,
        RegisterEventSessionLog,
    ],
    exports: [
        SESSION_LOGGING_SETTINGS,
        SessionLoggerService,
        SessionLogStoreService,
    ],
})
export class SessionLoggingModule {}
