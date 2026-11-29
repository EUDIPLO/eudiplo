import type { TrustListCreateDto } from "../../src/issuer/trust-list/dto/trust-list-create.dto.js";

/**
 * Scheme information for trust lists of tests that are not about it: every
 * list needs one (ETSI TS 119 602 clause 6.3.0).
 */
export const TEST_TRUST_LIST_SCHEME: TrustListCreateDto["scheme"] = {
    name: "EUDIPLO test scheme",
    operatorAddress: {
        streetAddress: "Example Street 1",
        locality: "Berlin",
        postalCode: "10115",
        country: "DE",
        contactUri: "operator@example.com",
        website: "https://operator.example/",
    },
    informationUri: "https://operator.example/scheme",
    policyUri: "https://operator.example/policy",
};
