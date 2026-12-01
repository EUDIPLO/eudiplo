import { Global, Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";
import { RegisterEventEntity } from "./entities/register-event.entity.js";
import { EventRegisterController } from "./event-register.controller.js";
import { EventRegisterService } from "./event-register.service.js";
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
        EventRegisterService,
        { provide: EVENT_RECORDER, useExisting: EventRegisterService },
    ],
    exports: [EventRegisterService, EVENT_RECORDER],
})
export class EventRegisterModule {}
