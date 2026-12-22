import { describe, expect, it } from "vitest";
import { VALIDATION_SCHEMA } from "../platform/config/combined.schema.js";
import { WEBHOOK_VALIDATION_SCHEMA } from "./webhook-validation.schema.js";

describe("WEBHOOK_VALIDATION_SCHEMA", () => {
    it("defaults to a 72 h retry window, 7 days of retention and a 5 s interval", () => {
        const { value, error } = WEBHOOK_VALIDATION_SCHEMA.validate({});
        expect(error).toBeUndefined();
        expect(value).toMatchObject({
            WEBHOOK_RETRY_WINDOW: 259_200,
            WEBHOOK_EVENT_RETENTION: 604_800,
            WEBHOOK_DELIVERY_INTERVAL: 5,
        });
    });

    it("refuses a retention shorter than the retry window", () => {
        const { error } = WEBHOOK_VALIDATION_SCHEMA.validate({
            WEBHOOK_RETRY_WINDOW: 3600,
            WEBHOOK_EVENT_RETENTION: 100,
        });
        expect(error?.message).toContain("WEBHOOK_EVENT_RETENTION");
    });

    it("refuses a retry window under a minute and an interval under a second", () => {
        expect(
            WEBHOOK_VALIDATION_SCHEMA.validate({ WEBHOOK_RETRY_WINDOW: 59 })
                .error,
        ).toBeDefined();
        expect(
            WEBHOOK_VALIDATION_SCHEMA.validate({ WEBHOOK_DELIVERY_INTERVAL: 0 })
                .error,
        ).toBeDefined();
    });

    it("refuses a private target that is no host, address or range", () => {
        const validate = (value: string) =>
            WEBHOOK_VALIDATION_SCHEMA.validate({
                OUTBOUND_URL_ALLOWED_PRIVATE_TARGETS: value,
            });
        const message = validate("a.internal,10.0.0.0/33").error?.message;
        expect(message).toContain("OUTBOUND_URL_ALLOWED_PRIVATE_TARGETS");
        expect(message).toContain("10.0.0.0/33");
        for (const valid of ["", "a.internal,10.0.0.0/8"])
            expect(validate(valid).error).toBeUndefined();
    });

    it("is part of the combined application schema", () => {
        expect(VALIDATION_SCHEMA.describe().keys).toHaveProperty(
            "WEBHOOK_EVENT_RETENTION",
        );
    });
});
