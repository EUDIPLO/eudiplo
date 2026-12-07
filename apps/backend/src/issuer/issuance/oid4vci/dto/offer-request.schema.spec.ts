import { describe, expect, it } from "vitest";
import { OfferRequestSchema } from "./offer-request.schema.js";

describe("OfferRequestSchema webhook claim source", () => {
    const body = (url: string) => ({
        response_type: "uri",
        flow: "pre_authorized_code",
        credentialConfigurationIds: ["pid"],
        credentialClaims: {
            pid: { type: "webhook", webhook: { url, auth: { type: "none" } } },
        },
    });

    it("accepts a webhook claim source", () => {
        expect(
            OfferRequestSchema.safeParse(body("https://hooks.example")).success,
        ).toBe(true);
    });

    it("rejects a webhook claim source with an empty URL", () => {
        const result = OfferRequestSchema.safeParse(body(""));

        expect(result.success).toBe(false);
        expect(JSON.stringify(result.error?.issues)).toContain('"url"');
    });
});

describe("OfferRequestSchema credentialLifetimeSeconds", () => {
    const body = (credentialLifetimeSeconds: unknown) => ({
        response_type: "uri",
        flow: "pre_authorized_code",
        credentialConfigurationIds: ["pid"],
        credentialLifetimeSeconds,
    });

    it("accepts a positive integer per offered configuration", () => {
        expect(OfferRequestSchema.parse(body({ pid: 3600 }))).toMatchObject({
            credentialLifetimeSeconds: { pid: 3600 },
        });
    });

    it.each([0, -1, 1.5, "soon", 3153600001])(
        "refuses %j seconds",
        (seconds) => {
            expect(
                OfferRequestSchema.safeParse(body({ pid: seconds })).success,
            ).toBe(false);
        },
    );

    it("refuses a configuration that is not offered, naming the field", () => {
        const result = OfferRequestSchema.safeParse(body({ mdl: 60 }));
        expect(result.error?.issues).toEqual([
            expect.objectContaining({
                path: ["credentialLifetimeSeconds"],
                message: expect.stringContaining("[mdl]"),
            }),
        ]);
    });
});
