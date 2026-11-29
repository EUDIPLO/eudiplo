import { describe, expect, it } from "vitest";
import { TrustListCreateSchema } from "./trust-list.schema.js";

const scheme = {
    name: "Example scheme",
    operatorAddress: {
        streetAddress: "Example Street 1",
        country: "DE",
        contactUri: "operator@example.com",
        website: "https://operator.example/",
    },
    informationUri: "https://operator.example/scheme",
    policyUri: "https://operator.example/policy",
};

const entity = (extra: Record<string, unknown> = {}, info = {}) => ({
    type: "internal",
    issuerKeyChainId: "issuer",
    revocationKeyChainId: "status",
    info: {
        name: "Provider",
        contactUri: "info@example.com",
        website: "https://example.com/",
        ...info,
    },
    ...extra,
});

/** The info fields that PID and wallet providers lists need. */
const annexInfo = {
    country: "DE",
    phone: "+49-30-1234567",
    uri: "https://example.com/terms",
    streetAddress: "Example Street 1",
    memberState: "DE",
};
const walletSolution = {
    name: "Example Wallet",
    uniqueIdentifier: "urn:example:wallet:1",
};

/** The paths of the issues the schema reports. */
const paths = (body: unknown) => {
    const result = TrustListCreateSchema.safeParse(body);
    return result.success
        ? []
        : result.error.issues.map((issue) => issue.path.join("."));
};

describe("TrustListCreateSchema", () => {
    it("needs the scheme information URI on every list", () => {
        const { informationUri: _, ...withoutUri } = scheme;
        expect(
            paths({
                profile: "pid-providers",
                scheme: withoutUri,
                entities: [entity({}, annexInfo)],
            }),
        ).toEqual(["scheme.informationUri"]);
        expect(paths({ scheme: withoutUri, entities: [entity()] })).toEqual([
            "scheme.informationUri",
        ]);
    });

    it("takes the Member State of PID and wallet providers only, as EU Member State code", () => {
        expect(
            paths({
                profile: "pid-providers",
                scheme,
                entities: [entity({}, { ...annexInfo, memberState: "EL" })],
            }),
        ).toEqual(["entities.0.info.memberState"]);
        expect(
            paths({
                profile: "pid-providers",
                scheme,
                entities: [entity({}, { ...annexInfo, memberState: "GR" })],
            }),
        ).toEqual([]);
        expect(
            paths({ scheme, entities: [entity({}, { memberState: "DE" })] }),
        ).toEqual(["entities.0.info.memberState"]);
    });

    it("bounds the free-text fields", () => {
        expect(
            paths({
                scheme: {
                    ...scheme,
                    name: "x".repeat(513),
                    policyUri: undefined,
                    legalNotice: "x".repeat(8193),
                },
                entities: [entity({}, { tradeName: "x".repeat(513) })],
            }),
        ).toEqual([
            "scheme.name",
            "scheme.legalNotice",
            "entities.0.info.tradeName",
        ]);
    });

    it("accepts a list of each profile with the fields it needs", () => {
        expect(paths({ scheme, entities: [entity()] })).toEqual([]);
        expect(
            paths({
                profile: "pid-providers",
                scheme,
                entities: [entity({}, annexInfo)],
            }),
        ).toEqual([]);
        expect(
            paths({
                profile: "wallet-providers",
                scheme,
                entities: [entity({ walletSolution }, annexInfo)],
            }),
        ).toEqual([]);
    });

    it("needs the scheme information and one of policyUri and legalNotice", () => {
        expect(paths({ entities: [entity()] })).toEqual(["scheme"]);
        const { policyUri: _, ...withoutPolicy } = scheme;
        expect(paths({ scheme: withoutPolicy, entities: [entity()] })).toEqual([
            "scheme.policyUri",
        ]);
        expect(
            paths({
                scheme: { ...scheme, legalNotice: "Notice" },
                entities: [entity()],
            }),
        ).toEqual(["scheme.legalNotice"]);
        expect(
            paths({
                scheme: { ...withoutPolicy, legalNotice: "Notice" },
                entities: [entity()],
            }),
        ).toEqual([]);
    });

    it("refuses providerType, which v3 replaced with the list profile", () => {
        expect(
            paths({
                scheme,
                entities: [entity({ providerType: "wallet-provider" })],
            }),
        ).toEqual(["entities.0"]);
    });

    it("asks a wallet providers list for the Annex E fields of each entity", () => {
        expect(
            paths({
                profile: "wallet-providers",
                scheme,
                entities: [entity()],
            }),
        ).toEqual([
            "entities.0.walletSolution",
            "entities.0.info.memberState",
            "entities.0.info.country",
            "entities.0.info.phone",
            "entities.0.info.streetAddress",
            "entities.0.info.uri",
        ]);
    });

    it("refuses a wallet solution outside wallet providers lists and identifiers outside eaa-providers lists", () => {
        expect(
            paths({ scheme, entities: [entity({ walletSolution })] }),
        ).toEqual(["entities.0.walletSolution"]);
        expect(
            paths({
                profile: "pid-providers",
                scheme,
                identifiers: { loteType: "https://rulebook.example/type" },
                entities: [entity({}, annexInfo)],
            }),
        ).toEqual(["identifiers"]);
        expect(
            paths({
                scheme,
                identifiers: { loteType: "https://rulebook.example/type" },
                entities: [entity()],
            }),
        ).toEqual([]);
    });

    it("refuses identifiers and wallet solution references that are no URIs", () => {
        expect(
            paths({
                scheme,
                identifiers: { issuanceServiceType: "EAA issuance" },
                entities: [entity()],
            }),
        ).toEqual(["identifiers.issuanceServiceType"]);
        expect(
            paths({
                profile: "wallet-providers",
                scheme,
                entities: [
                    entity(
                        {
                            walletSolution: {
                                ...walletSolution,
                                uniqueIdentifier: "EUDIW 2026/1",
                            },
                        },
                        annexInfo,
                    ),
                ],
            }),
        ).toEqual(["entities.0.walletSolution.uniqueIdentifier"]);
    });
});
