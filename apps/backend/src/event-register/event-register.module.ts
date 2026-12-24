import { Global, Module } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { TypeOrmModule } from "@nestjs/typeorm";
import {
    ENCRYPTION_KEY_PROVIDER,
    type EncryptionKeyProvider,
} from "../platform/data-encryption/providers/encryption-key-provider.interface.js";
import { CheckpointJob } from "./adapters/checkpoint.job.js";
import { S3CheckpointStore } from "./adapters/s3-checkpoint-store.js";
import { PublishCheckpoints } from "./application/publish-checkpoints.js";
import {
    CHECKPOINT_SETTINGS,
    type CheckpointSettings,
} from "./checkpoint-settings.js";
import { checkpointSigner } from "./domain/checkpoint-signature.js";
import { RegisterEventEntity } from "./entities/register-event.entity.js";
import { EventRegisterController } from "./event-register.controller.js";
import { EventRegisterService } from "./event-register.service.js";
import {
    EVENT_REGISTER_SETTINGS,
    type EventRegisterSettings,
} from "./event-register-settings.js";
import { EVENT_READER } from "./ports/event-reader.js";
import { EVENT_RECORDER } from "./ports/event-recorder.js";

/** The checkpoint settings, or `null` when no bucket is configured. */
export function checkpointSettings(
    config: ConfigService,
): CheckpointSettings | null {
    // `||`: the config service returns an empty variable as "".
    const text = (name: string) => config.get<string>(name) || undefined;
    const bucket = text("EVENT_CHECKPOINT_S3_BUCKET");
    if (!bucket) return null;
    const accessKeyId = text("EVENT_CHECKPOINT_S3_ACCESS_KEY_ID");
    const secretAccessKey = text("EVENT_CHECKPOINT_S3_SECRET_ACCESS_KEY");
    return {
        intervalMs:
            config.getOrThrow<number>("EVENT_CHECKPOINT_INTERVAL") * 1000,
        prefix: config.getOrThrow<string>("EVENT_CHECKPOINT_S3_PREFIX"),
        s3: {
            bucket,
            region: config.getOrThrow<string>("EVENT_CHECKPOINT_S3_REGION"),
            endpoint: text("EVENT_CHECKPOINT_S3_ENDPOINT"),
            forcePathStyle: config.getOrThrow<boolean>(
                "EVENT_CHECKPOINT_S3_FORCE_PATH_STYLE",
            ),
            ...(accessKeyId && secretAccessKey
                ? { credentials: { accessKeyId, secretAccessKey } }
                : {}),
        },
    };
}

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
        {
            provide: CHECKPOINT_SETTINGS,
            inject: [ConfigService],
            useFactory: checkpointSettings,
        },
        {
            provide: PublishCheckpoints,
            inject: [
                CHECKPOINT_SETTINGS,
                EventRegisterService,
                ENCRYPTION_KEY_PROVIDER,
            ],
            useFactory: (
                settings: CheckpointSettings | null,
                register: EventRegisterService,
                keyProvider: EncryptionKeyProvider,
            ) =>
                settings &&
                new PublishCheckpoints(
                    register,
                    new S3CheckpointStore(settings.s3),
                    async () => checkpointSigner(await keyProvider.getKey()),
                    settings.prefix,
                ),
        },
        CheckpointJob,
    ],
    exports: [EventRegisterService, EVENT_RECORDER, EVENT_READER],
})
export class EventRegisterModule {}
