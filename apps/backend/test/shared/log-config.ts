import type { ConfigService } from "@nestjs/config";
import { LOG_VALIDATION_SCHEMA } from "../../src/platform/observability/log-validation.schema.js";

/** The configuration of the backend with these logging variables set. */
export function logConfig(variables: Record<string, unknown>): ConfigService {
    const { value, error } = LOG_VALIDATION_SCHEMA.validate(variables);
    if (error) throw error;
    return {
        get: (key: string) => value[key],
        getOrThrow: (key: string) => {
            if (value[key] === undefined) throw new Error(`${key} is not set`);
            return value[key];
        },
    } as unknown as ConfigService;
}
