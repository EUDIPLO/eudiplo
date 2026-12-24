import { ConfigService } from "@nestjs/config";
import { describe, expect, it } from "vitest";
import { SessionLoggingModule } from "./session-logging.module.js";
import {
    SESSION_LOGGING_SETTINGS,
    type SessionLoggingSettings,
} from "./session-logging-settings.js";

function settingsFor(values: Record<string, unknown>): SessionLoggingSettings {
    const providers: {
        provide?: unknown;
        useFactory?: (config: ConfigService) => SessionLoggingSettings;
    }[] = Reflect.getMetadata("providers", SessionLoggingModule);
    const provider = providers.find(
        ({ provide }) => provide === SESSION_LOGGING_SETTINGS,
    );
    return provider!.useFactory!(new ConfigService(values));
}

describe("session logging settings", () => {
    it.each([
        [true, "errors", "errors"],
        [true, "off", "off"],
        // Without the session logger, no store setting has an effect.
        [false, "all", "off"],
    ])(
        "with LOG_ENABLE_SESSION_LOGGER=%s and LOG_SESSION_STORE=%s, stores %s",
        (enabled, configured, storeMode) => {
            expect(
                settingsFor({
                    LOG_ENABLE_SESSION_LOGGER: enabled,
                    LOG_SESSION_STORE: configured,
                }),
            ).toEqual({ enabled, storeMode });
        },
    );
});
