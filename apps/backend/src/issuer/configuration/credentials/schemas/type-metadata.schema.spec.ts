import { describe, expect, it } from "vitest";
import { SCA_ATTESTATION_CATEGORY, VctSchema } from "./type-metadata.schema.js";

const paymentType = {
    schema: "urn:eudi:sca:payment:1",
    claims: [
        {
            path: ["payload", "amount"],
            visualisation: 1,
            display: [{ locale: "en", label: "Amount" }],
        },
    ],
    ui_labels: {
        affirmative_action_label: [
            { lang: "en", value: "Confirm payment" },
            { lang: "de", value: "Zahlung bestätigen" },
        ],
    },
};

const issues = (input: unknown) => {
    const result = VctSchema.safeParse(input);
    return result.success
        ? []
        : result.error.issues.map((issue) => ({
              path: issue.path.join("."),
              message: issue.message,
          }));
};

describe("VctSchema", () => {
    it("accepts TS12 SCA attestation metadata", () => {
        const metadata = {
            name: "Payment credential",
            category: SCA_ATTESTATION_CATEGORY,
            transaction_data_types: {
                "urn:eudi:sca:payment:1": paymentType,
                "urn:eudi:sca:login_risk_transaction:1": {
                    schema_uri: "https://bank.example/login.json",
                    claims_uri: "https://bank.example/claims.json",
                    ui_labels_uri: "https://bank.example/labels.json",
                },
            },
        };
        expect(VctSchema.parse(metadata)).toEqual(metadata);
    });

    it("keeps members of nested objects it does not know", () => {
        const metadata = {
            transaction_data_types: {
                "urn:eudi:sca:payment:1": {
                    ...paymentType,
                    rulebook_parameter: true,
                },
            },
            display: [{ locale: "en", name: "Card", extra: 1 }],
        };
        expect(VctSchema.parse(metadata)).toEqual(metadata);
    });

    it("accepts an embedded JSON Schema for a transaction data type", () => {
        const metadata = {
            transaction_data_types: {
                "https://bank.example/trx/payment": {
                    schema: {
                        type: "object",
                        properties: { amount: { type: "string" } },
                    },
                    ui_labels_uri: "https://bank.example/labels.json",
                },
            },
        };
        expect(VctSchema.parse(metadata)).toEqual(metadata);
    });

    it("takes locale or lang in transaction data claim labels, as one language", () => {
        const claim = (display: unknown[]) => ({
            transaction_data_types: {
                "urn:eudi:sca:payment:1": {
                    claims: [{ path: ["payload", "amount"], display }],
                },
            },
        });
        const at =
            "transaction_data_types.urn:eudi:sca:payment:1.claims.0.display";
        expect(
            issues(
                claim([
                    { locale: "en", label: "Amount" },
                    { lang: "EN", label: "Amount" },
                ]),
            ),
        ).toEqual([
            {
                path: `${at}.1`,
                message: "Language EN is already used by entry 1.",
            },
        ]);
        expect(
            issues(claim([{ locale: "en", lang: "de", label: "Amount" }])),
        ).toEqual([
            {
                path: `${at}.0`,
                message:
                    "Set exactly one of `locale` and `lang` in each entry.",
            },
        ]);
    });

    it("requires lang in UI labels and locale in SD-JWT VC display entries", () => {
        const result = issues({
            display: [{ lang: "en", name: "Card" }],
            claims: [
                { path: ["iban"], display: [{ lang: "en", label: "IBAN" }] },
            ],
            transaction_data_types: {
                "urn:eudi:sca:payment:1": {
                    ui_labels: {
                        affirmative_action_label: [
                            { locale: "en", value: "Confirm" },
                        ],
                    },
                },
            },
        }).map(({ path }) => path);
        expect(result).toEqual(
            expect.arrayContaining([
                "display.0.locale",
                "claims.0.display.0.locale",
                "transaction_data_types.urn:eudi:sca:payment:1.ui_labels.affirmative_action_label.0.lang",
            ]),
        );
    });

    it("refuses a language twice in UI labels and in display entries", () => {
        expect(
            issues({
                display: [
                    { locale: "de", name: "Karte" },
                    { locale: "DE", name: "Karte" },
                ],
                transaction_data_types: {
                    "urn:eudi:sca:payment:1": {
                        ui_labels: {
                            affirmative_action_label: [
                                { lang: "en", value: "Confirm" },
                                { lang: "EN", value: "Confirm" },
                            ],
                        },
                    },
                },
            }),
        ).toEqual([
            {
                path: "display.1",
                message: "Language DE is already used by entry 1.",
            },
            {
                path: "transaction_data_types.urn:eudi:sca:payment:1.ui_labels.affirmative_action_label.1",
                message: "Language EN is already used by entry 1.",
            },
        ]);
    });

    it("requires transaction data types for an SCA attestation", () => {
        expect(issues({ category: SCA_ATTESTATION_CATEGORY })).toEqual([
            {
                path: "transaction_data_types",
                message:
                    "An SCA attestation needs at least one transaction data type (TS12 Section 4.1).",
            },
        ]);
        expect(issues({ category: "urn:example:other" })).toEqual([]);
    });

    it("checks integrity metadata of referenced TS12 documents", () => {
        const type = (integrity: string) => ({
            transaction_data_types: {
                "urn:eudi:sca:payment:1": {
                    ui_labels_uri: "https://bank.example/labels.json",
                    "ui_labels_uri#integrity": integrity,
                },
            },
        });
        expect(
            issues(type("sha256-47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=")),
        ).toEqual([]);
        expect(issues(type("md5-abc"))).toHaveLength(1);
    });

    it("still refuses unknown top-level members", () => {
        expect(issues({ categroy: SCA_ATTESTATION_CATEGORY })).toHaveLength(1);
    });

    it("refuses both members of an exclusive pair", () => {
        expect(
            issues({
                transaction_data_types: {
                    "urn:eudi:sca:payment:1": {
                        ...paymentType,
                        schema_uri: "https://bank.example/payment.json",
                        ui_labels_uri: "https://bank.example/labels.json",
                    },
                },
            }).map(({ path }) => path),
        ).toEqual([
            "transaction_data_types.urn:eudi:sca:payment:1.schema_uri",
            "transaction_data_types.urn:eudi:sca:payment:1.ui_labels_uri",
        ]);
    });

    it("checks UI labels and visualisation levels", () => {
        const result = issues({
            transaction_data_types: {
                "urn:eudi:sca:payment:1": {
                    claims: [{ path: ["payload", "amount"], visualisation: 5 }],
                    ui_labels: {
                        transaction_title: [
                            { lang: "en", value: "x".repeat(51) },
                        ],
                    },
                },
            },
        });
        expect(result.map(({ message }) => message)).toEqual(
            expect.arrayContaining([
                "The UI labels need affirmative_action_label (TS12 Section 3.3.3).",
                "transaction_title may have at most 50 characters.",
            ]),
        );
        expect(result.some(({ path }) => path.endsWith("visualisation"))).toBe(
            true,
        );
    });

    it("accepts SD-JWT VC display and claim metadata", () => {
        const metadata = {
            display: [
                {
                    locale: "en-US",
                    name: "Payment card",
                    dir: "ltr",
                    rendering: {
                        simple: {
                            logo: {
                                uri: "https://bank.example/logo.png",
                                "uri#integrity": "sha256-abc",
                                alt_text: "Bank logo",
                            },
                            background_color: "#12107c",
                            text_color: "#ffffff",
                        },
                        svg_templates: [
                            {
                                uri: "data:image/svg+xml;base64,PHN2Zy8+",
                            },
                        ],
                    },
                },
            ],
            claims: [
                {
                    path: ["iban"],
                    display: [{ locale: "en-US", label: "IBAN" }],
                    mandatory: true,
                    sd: "always",
                    svg_id: "iban",
                },
                { path: ["cards", null, "number"], sd: "always" },
            ],
        };
        expect(VctSchema.parse(metadata)).toEqual(metadata);
    });

    it("refuses invalid display entries", () => {
        expect(
            issues({
                display: [
                    { name: "No language" },
                    { lang: "en", name: "Only lang" },
                    { locale: "de", name: "Karte" },
                    { locale: "DE", name: "Duplicate" },
                    {
                        locale: "fr",
                        name: "Carte",
                        rendering: {
                            simple: {},
                            svg_templates: [
                                { uri: "http://bank.example/a.svg" },
                                { uri: "https://bank.example/b.svg" },
                            ],
                        },
                    },
                ],
            }).map(({ path }) => path),
        ).toEqual(
            expect.arrayContaining([
                "display.0.locale",
                "display.1.locale",
                "display.4.rendering.simple",
                "display.4.rendering.svg_templates",
                "display.4.rendering.svg_templates.0.uri",
            ]),
        );
    });

    it("refuses invalid claim metadata", () => {
        expect(
            issues({
                claims: [
                    { path: [] },
                    { path: ["a", -1] },
                    { path: ["b"], sd: "sometimes" },
                    { path: ["d"], svg_id: "1d" },
                ],
            }).map(({ path }) => path),
        ).toEqual([
            "claims.0.path",
            "claims.1.path.1",
            "claims.2.sd",
            "claims.3.svg_id",
        ]);
    });

    it("refuses svg_id on a path with null and duplicate svg_ids", () => {
        expect(
            issues({
                claims: [
                    { path: ["c", null], svg_id: "c" },
                    { path: ["e"], svg_id: "dup" },
                    { path: ["f"], svg_id: "dup" },
                ],
            }).map(({ path }) => path),
        ).toEqual(["claims.0.svg_id", "claims.2.svg_id"]);
    });
});
