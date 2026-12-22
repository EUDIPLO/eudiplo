import { describe, expect, it } from "vitest";
import type { SessionOfferRequest } from "../../../../../session/domain/session-data.js";
import { mayAuthorizeOffer } from "./offer-redemption.js";

const offer = (request: Partial<SessionOfferRequest> = {}) => ({
    response_type: "uri" as const,
    flow: "authorization_code" as const,
    credentialConfigurationIds: ["pid"],
    ...request,
});

describe("mayAuthorizeOffer", () => {
    it.each(["login", "built-in", undefined])(
        "refuses a pre-authorized offer at %s, whatever server its session names",
        (serverId) => {
            for (const authorizationServerId of [
                "login",
                "built-in",
                undefined,
            ])
                expect(
                    mayAuthorizeOffer(
                        {
                            authorizationServerId,
                            credentialPayload: offer({
                                flow: "pre_authorized_code",
                            }),
                        },
                        serverId,
                    ),
                ).toBe(false);
        },
    );

    it("accepts an offer without a named server only at the one selected for it", () => {
        const session = {
            authorizationServerId: "login",
            credentialPayload: offer(),
        };
        expect(mayAuthorizeOffer(session, "login")).toBe(true);
        expect(mayAuthorizeOffer(session, "other")).toBe(false);
        expect(mayAuthorizeOffer(session, undefined)).toBe(false);
    });

    it("treats an empty authorization_server as none, as the selection does", () => {
        const session = {
            authorizationServerId: "login",
            credentialPayload: offer({ authorization_server: "" }),
        };
        expect(mayAuthorizeOffer(session, "login")).toBe(true);
        expect(mayAuthorizeOffer(session, "other")).toBe(false);
    });

    it("compares the named entry, not the issuer URL that chained entries share", () => {
        const session = {
            authorizationServerId: "https://issuer.example/chained-as",
            credentialPayload: offer({ authorization_server: "second" }),
        };
        expect(mayAuthorizeOffer(session, "second")).toBe(true);
        expect(mayAuthorizeOffer(session, "first")).toBe(false);
    });

    it("refuses an offer whose request was removed with its claims", () => {
        expect(
            mayAuthorizeOffer({ authorizationServerId: "login" }, "login"),
        ).toBe(false);
    });

    it("accepts a session that names no server", () => {
        expect(mayAuthorizeOffer({}, "login")).toBe(true);
        expect(mayAuthorizeOffer({ credentialPayload: offer() }, "login")).toBe(
            true,
        );
    });
});
