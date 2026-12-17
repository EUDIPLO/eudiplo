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

describe("OfferRequestSchema tx_code", () => {
    const body = (flow: string, extra: Record<string, unknown>) => ({
        response_type: "uri",
        flow,
        credentialConfigurationIds: ["pid"],
        ...extra,
    });

    it("accepts a transaction code with the pre-authorized code flow", () => {
        expect(
            OfferRequestSchema.parse(
                body("pre_authorized_code", {
                    tx_code: "1234",
                    tx_code_description: "PIN from the letter",
                }),
            ),
        ).toMatchObject({ tx_code: "1234" });
    });

    it.each(["tx_code", "tx_code_description"])(
        "refuses %s with the authorization code flow, naming the field",
        (field) => {
            const result = OfferRequestSchema.safeParse(
                body("authorization_code", { [field]: "1234" }),
            );
            expect(result.error?.issues).toEqual([
                expect.objectContaining({
                    path: [field],
                    message: `${field} is only allowed with flow "pre_authorized_code"`,
                }),
            ]);
        },
    );

    it("refuses an empty transaction code", () => {
        expect(
            OfferRequestSchema.safeParse(
                body("pre_authorized_code", { tx_code: "" }),
            ).success,
        ).toBe(false);
    });

    it("accepts the authorization code flow without a transaction code", () => {
        expect(
            OfferRequestSchema.safeParse(body("authorization_code", {}))
                .success,
        ).toBe(true);
    });
});
