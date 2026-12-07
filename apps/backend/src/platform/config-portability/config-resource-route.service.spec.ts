import { describe, expect, it } from "vitest";
import { ConfigResourceRouteService } from "./config-resource-route.service.js";

describe("ConfigResourceRouteService", () => {
    const service = new ConfigResourceRouteService();

    it("matches singleton, collection, and item mutations", () => {
        expect(service.match("PUT", "/api/key-chain/providers/config")).toEqual(
            {
                kind: "KmsConfig",
                id: "kms",
                create: false,
            },
        );
        expect(
            service.match("POST", "/api/issuer/credentials", { id: "pid" }),
        ).toEqual({ kind: "CredentialConfig", id: "pid", create: true });
        expect(
            service.match("PATCH", "/api/verifier/config/age-check"),
        ).toEqual({
            kind: "PresentationConfig",
            id: "age-check",
            create: false,
        });
        expect(service.match("PATCH", "/api/tenant/tenant-a")).toEqual({
            kind: "Tenant",
            id: "tenant",
            create: false,
            tenantId: "tenant-a",
        });
    });

    it("marks only the secret rotation of a client as reaching other tenants", () => {
        expect(
            service.match("POST", "/api/client/automation/rotate-secret"),
        ).toEqual({
            kind: "Client",
            id: "automation",
            create: false,
            crossTenant: true,
        });
        expect(service.match("PATCH", "/api/client/automation")).toEqual({
            kind: "Client",
            id: "automation",
            create: false,
        });
        expect(service.match("DELETE", "/client/automation/")).toEqual({
            kind: "Client",
            id: "automation",
            create: false,
        });
    });

    it("treats the default access key chain as the key chain defaults", () => {
        expect(service.match("PUT", "/api/key-chain/access/default")).toEqual({
            kind: "KeyChainDefaults",
            id: "defaults",
            create: false,
        });
    });

    it("does not confuse key import with a key named import", () => {
        expect(
            service.match("POST", "/api/key-chain/import", { id: "issuer" }),
        ).toEqual({ kind: "KeyChain", id: "issuer", create: true });
    });

    it("does not take reconciling for a write to a status list named reconcile", () => {
        expect(
            service.match("POST", "/api/status-lists/reconcile", {}),
        ).toBeUndefined();
        expect(
            service.match("PATCH", "/api/status-lists/reconcile", {}),
        ).toEqual({ kind: "StatusList", id: "reconcile", create: false });
    });

    it("takes only /secrets for a secret of the tenant, not the secrets of an OIDC client", () => {
        expect(service.match("POST", "/api/secrets", { id: "crm" })).toEqual({
            kind: "Secret",
            id: "crm",
            create: true,
        });
        for (const method of ["PUT", "DELETE"])
            expect(service.match(method, "/api/secrets/crm", {})).toEqual({
                kind: "Secret",
                id: "crm",
                create: false,
            });
        expect(
            service.match("POST", "/api/oidc-clients/shop/secrets", {
                id: "crm",
            })?.kind,
        ).not.toBe("Secret");
        expect(
            service.match("DELETE", "/api/oidc-clients/shop/secrets/one", {})
                ?.kind,
        ).not.toBe("Secret");
    });

    it("ignores bundle operations and unrelated operational endpoints", () => {
        expect(
            service.match("POST", "/api/config-bundles/import", {}),
        ).toBeUndefined();
        expect(
            service.match("POST", "/api/registrar/access-certificate", {}),
        ).toBeUndefined();
        expect(
            service.match(
                "POST",
                "/api/issuer/config/registration-cert/reissue",
                {},
            ),
        ).toBeUndefined();
        expect(
            service.match(
                "POST",
                "/api/verifier/config/issuer-metadata/resolve",
                {},
            ),
        ).toBeUndefined();
        expect(
            service.match("POST", "/api/key-chain/issuer/rotate", {}),
        ).toBeUndefined();
    });
});
