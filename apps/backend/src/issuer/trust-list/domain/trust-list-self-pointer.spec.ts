import type { LoTE } from "@owf/eudi-lote";
import { describe, expect, it } from "vitest";
import {
    selfPointerIdentity,
    withCurrentSelfReferences,
} from "./trust-list-self-pointer.js";

const WALLET_TYPE = "http://uri.etsi.org/19602/LoTEType/EUWalletProvidersList";

/** A wallet providers list built when the instance had another PUBLIC_URL. */
const stored = (overrides: Partial<LoTE["ListAndSchemeInformation"]> = {}) =>
    ({
        ListAndSchemeInformation: {
            LoTEVersionIdentifier: 1,
            LoTESequenceNumber: 2,
            LoTEType: WALLET_TYPE,
            SchemeOperatorName: [{ lang: "en", value: "Operator" }],
            SchemeInformationURI: [
                { lang: "en", uriValue: "https://operator.example/scheme" },
                {
                    lang: "en",
                    uriValue:
                        "https://old.example/issuers/t/trust-list/l/versions",
                },
            ],
            PointersToOtherLoTE: [
                {
                    LoTELocation: "https://old.example/issuers/t/trust-list/l",
                    ServiceDigitalIdentities: [selfPointerIdentity("OLDCERT")],
                    LoTEQualifiers: [
                        {
                            LoTEType: WALLET_TYPE,
                            SchemeOperatorName: [
                                { lang: "en", value: "Operator" },
                            ],
                            MimeType: "application/jwt",
                        },
                    ],
                },
            ],
            ListIssueDateTime: "2026-11-01T00:00:00Z",
            NextUpdate: "2026-12-01T00:00:00Z",
            ...overrides,
        },
    }) as LoTE;

const current = {
    url: "https://new.example/issuers/t/trust-list/l",
    signerCertificate: "NEWCERT",
};

describe("withCurrentSelfReferences", () => {
    it("points to the current URL and certificate, also when the stored pointer has another base URL", () => {
        const info = withCurrentSelfReferences(
            stored(),
            current,
        ).ListAndSchemeInformation;

        expect(info.PointersToOtherLoTE).toEqual([
            expect.objectContaining({
                LoTELocation: current.url,
                ServiceDigitalIdentities: [selfPointerIdentity("NEWCERT")],
            }),
        ]);
        // Without versionsUrl the scheme's own URIs stay.
        expect(info.SchemeInformationURI?.[1].uriValue).toBe(
            "https://old.example/issuers/t/trust-list/l/versions",
        );
    });

    it("moves the default versions URI along when asked", () => {
        const info = withCurrentSelfReferences(stored(), {
            ...current,
            versionsUrl: `${current.url}/versions`,
        }).ListAndSchemeInformation;

        expect(info.SchemeInformationURI).toEqual([
            { lang: "en", uriValue: "https://operator.example/scheme" },
            { lang: "en", uriValue: `${current.url}/versions` },
        ]);
    });

    it("finds the self pointer by its type among other pointers", () => {
        const other = {
            LoTELocation: "https://other.example/list",
            ServiceDigitalIdentities: [selfPointerIdentity("OTHER")],
            LoTEQualifiers: [
                {
                    LoTEType: "https://other.example/type",
                    SchemeOperatorName: [{ lang: "en", value: "Other" }],
                    MimeType: "application/jwt",
                },
            ],
        };
        const lote = stored();
        lote.ListAndSchemeInformation.PointersToOtherLoTE = [
            other,
            ...lote.ListAndSchemeInformation.PointersToOtherLoTE!,
        ];

        const pointers = withCurrentSelfReferences(lote, current)
            .ListAndSchemeInformation.PointersToOtherLoTE!;

        expect(pointers[0]).toEqual(other);
        expect(pointers[1].LoTELocation).toBe(current.url);
    });

    it("leaves lists of other types and lists without pointers alone", () => {
        const eaa = stored({
            LoTEType: "http://uri.etsi.org/19602/LoTEType/EUEAAProvidersList",
        });
        expect(withCurrentSelfReferences(eaa, current)).toBe(eaa);
        const without = stored({ PointersToOtherLoTE: undefined });
        expect(withCurrentSelfReferences(without, current)).toBe(without);
    });
});
