import { Global, Module } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { TypeOrmModule } from "@nestjs/typeorm";
import { RegisterEventEntity } from "./entities/register-event.entity.js";
import { EventRegisterController } from "./event-register.controller.js";
import { EventRegisterService } from "./event-register.service.js";
import {
    EVENT_REGISTER_SETTINGS,
    type EventRegisterSettings,
} from "./event-register-settings.js";
import { EVENT_READER } from "./ports/event-reader.js";
import { EVENT_RECORDER } from "./ports/event-recorder.js";

/**
 * The tenant event register. Global, so every capability that records
 * events injects `EVENT_RECORDER` without importing this module.
 */
@Global()
@Module({
    imports: [TypeOrmModule.forFeature([RegisterEventEntity])],
    controllers: [EventRegisterController],
    providers: [
        {
            provide: EVENT_REGISTER_SETTINGS,
            inject: [ConfigService],
            useFactory: (config: ConfigService): EventRegisterSettings => ({
                storeReference:
                    config.get<boolean>("EVENT_REGISTER_REFERENCE", true) !==
                    false,
            }),
        },
        EventRegisterService,
        { provide: EVENT_RECORDER, useExisting: EventRegisterService },
        { provide: EVENT_READER, useExisting: EventRegisterService },
    ],
    exports: [EventRegisterService, EVENT_RECORDER, EVENT_READER],
})
export class EventRegisterModule {}
