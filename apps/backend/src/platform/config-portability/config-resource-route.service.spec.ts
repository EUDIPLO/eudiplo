import { describe, expect, it } from "vitest";
import {
    ConfigResourceRouteService,
    configRoute,
} from "./config-resource-route.service.js";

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

    // The role check for shorter retention reads the stored settings before it
    // writes: the tenant's configuration lock keeps another write out between.
    it.each(["PUT", "DELETE"])(
        "treats %s of the session settings as a change of the tenant",
        (method) => {
            expect(service.match(method, "/api/session-config")).toEqual({
                kind: "Tenant",
                id: "tenant",
                create: false,
            });
        },
    );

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

    // Express routes a path without regard to case and decodes its
    // parameters; a spelling the handler accepts must name the same resource.
    it.each([
        [
            "PUT",
            "/api/Key-Chain/Providers/Config",
            undefined,
            "KmsConfig",
            "kms",
        ],
        [
            "PUT",
            "/API/KEY-CHAIN/ACCESS/DEFAULT",
            undefined,
            "KeyChainDefaults",
            "defaults",
        ],
        ["PUT", "/api/Issuer/Config", undefined, "IssuanceConfig", "issuance"],
        ["PUT", "/api/Session-Config", undefined, "Tenant", "tenant"],
        ["PUT", "/api/Status-List-Config", undefined, "Tenant", "tenant"],
        ["PATCH", "/api/Client/automation", undefined, "Client", "automation"],
        [
            "POST",
            "/api/Client/automation/Rotate-Secret",
            undefined,
            "Client",
            "automation",
        ],
        [
            "PATCH",
            "/api/Issuer/Credentials/pid",
            undefined,
            "CredentialConfig",
            "pid",
        ],
        [
            "PATCH",
            "/api/ISSUER/policies/adult",
            undefined,
            "IssuancePolicy",
            "adult",
        ],
        [
            "PATCH",
            "/api/Verifier/Config/age-check",
            undefined,
            "PresentationConfig",
            "age-check",
        ],
        [
            "PATCH",
            "/api/issuer/Attribute-Providers/registry",
            undefined,
            "AttributeProvider",
            "registry",
        ],
        [
            "PATCH",
            "/api/issuer/Webhook-Endpoints/events",
            undefined,
            "WebhookEndpoint",
            "events",
        ],
        ["DELETE", "/api/Key-Chain/signing", undefined, "KeyChain", "signing"],
        ["PUT", "/api/Trust-List/wallets", undefined, "TrustList", "wallets"],
        [
            "PUT",
            "/api/Federation-Trust-Anchor/eu",
            undefined,
            "FederationTrustAnchor",
            "eu",
        ],
        ["PUT", "/api/Status-Lists/main", undefined, "StatusList", "main"],
        ["PUT", "/API/Secrets/webhook-key", undefined, "Secret", "webhook-key"],
        [
            "POST",
            "/api/Issuer/Credentials",
            { id: "pid" },
            "CredentialConfig",
            "pid",
        ],
        [
            "POST",
            "/api/Key-Chain/Import",
            { id: "signing" },
            "KeyChain",
            "signing",
        ],
        [
            "POST",
            "/api/Secrets",
            { id: "webhook-key" },
            "Secret",
            "webhook-key",
        ],
        [
            "POST",
            "/api/Client",
            { clientId: "automation" },
            "Client",
            "automation",
        ],
    ] as const)(
        "matches %s %s whatever the case of the path",
        (method, path, body, kind, id) => {
            expect(service.match(method, path, body)).toMatchObject({
                kind,
                id,
            });
            // The same resource as the path in lower case names.
            expect(service.match(method, path, body)).toEqual(
                service.match(method, path.toLowerCase(), body),
            );
        },
    );

    it.each([
        ["/API/Tenant", { id: "tenant-a" }, "Tenant", "tenant"],
        ["/api/Issuer/Policies", { id: "adult" }, "IssuancePolicy", "adult"],
        ["/api/Verifier/Config", { id: "age" }, "PresentationConfig", "age"],
        [
            "/api/issuer/Attribute-Providers",
            { id: "reg" },
            "AttributeProvider",
            "reg",
        ],
        [
            "/api/issuer/Webhook-Endpoints",
            { id: "events" },
            "WebhookEndpoint",
            "events",
        ],
        ["/api/Key-Chain", { id: "signing" }, "KeyChain", "signing"],
        ["/api/Trust-List", { id: "wallets" }, "TrustList", "wallets"],
        [
            "/api/Federation-Trust-Anchor",
            { id: "eu" },
            "FederationTrustAnchor",
            "eu",
        ],
        ["/api/Status-Lists", { id: "main" }, "StatusList", "main"],
    ] as const)(
        "matches a create through %s whatever the case of the path",
        (path, body, kind, id) => {
            expect(service.match("POST", path, body)).toMatchObject({
                kind,
                id,
                create: true,
            });
            expect(service.match("POST", path, body)).toEqual(
                service.match("POST", path.toLowerCase(), body),
            );
        },
    );

    it("takes the tenant of a create from the body whatever the case of the path", () => {
        expect(
            service.match("POST", "/API/Tenant", { id: "tenant-a" }),
        ).toMatchObject({ tenantId: "tenant-a" });
    });

    // Names of routes are no reserved IDs: only POST reaches the import
    // route, and bundle operations have a path of their own.
    it.each([
        ["DELETE", "/api/key-chain/import", "import"],
        ["DELETE", "/api/key-chain/Import", "Import"],
        ["PUT", "/api/Key-Chain/IMPORT/", "IMPORT"],
    ] as const)(
        "takes %s %s for the key chain with that ID",
        (method, path, id) => {
            expect(service.match(method, path, {})).toEqual({
                kind: "KeyChain",
                id,
                create: false,
            });
            // An ID in the body names no other resource.
            expect(service.match(method, path, { id: "other" })).toEqual({
                kind: "KeyChain",
                id,
                create: false,
            });
        },
    );

    it.each([
        ["DELETE", "/api/secrets/Config-Bundles", "Secret", "Config-Bundles"],
        [
            "PUT",
            "/api/key-chain/config-bundles-backup",
            "KeyChain",
            "config-bundles-backup",
        ],
        [
            "PATCH",
            "/api/issuer/credentials/CONFIG-BUNDLES",
            "CredentialConfig",
            "CONFIG-BUNDLES",
        ],
    ] as const)(
        "takes %s %s for a resource, not for a bundle operation",
        (method, path, kind, id) => {
            expect(service.match(method, path)).toEqual({
                kind,
                id,
                create: false,
            });
        },
    );

    it("keeps what is no config resource out whatever the case of the path", () => {
        expect(
            service.match("POST", "/api/Verifier/OIDC-Clients/shop/Secrets", {
                id: "crm",
            }),
        ).toBeUndefined();
        expect(
            service.match("POST", "/api/Key-Chain/issuer/Rotate", {}),
        ).toBeUndefined();
        expect(
            service.match(
                "POST",
                "/API/Config-Bundles/Resources/KeyChain/x/detach",
            ),
        ).toBeUndefined();
        expect(service.match("POST", "/Config-Bundles/plan")).toBeUndefined();
    });

    it.each(["/api/key-chain/import", "/API/Key-Chain/Import/"])(
        "names no resource for a key import without an ID (%s)",
        (path) => {
            expect(service.match("POST", path, {})).toBeUndefined();
            expect(service.match("POST", path, { key: {} })).toBeUndefined();
        },
    );

    // A pattern covers the whole path of its route. A resource of one kind
    // whose path ends like the route of another kind stays what it is, and
    // a body names no tenant for it.
    it.each([
        [
            "DELETE",
            "/api/key-chain/tenant",
            { id: "victim" },
            "KeyChain",
            "tenant",
        ],
        ["PUT", "/api/secrets/tenant", { id: "victim" }, "Secret", "tenant"],
        [
            "PATCH",
            "/api/issuer/credentials/client",
            { clientId: "victim" },
            "CredentialConfig",
            "client",
        ],
        [
            "DELETE",
            "/api/trust-list/secrets",
            { id: "victim" },
            "TrustList",
            "secrets",
        ],
    ] as const)(
        "takes %s %s for the resource of its own route",
        (method, path, body, kind, id) => {
            const match = service.match(method, path, body);
            expect(match).toEqual({ kind, id, create: false });
            expect(match?.tenantId).toBeUndefined();
        },
    );

    it.each([
        ["POST", "/api/key-chain/tenant/rotate"],
        ["POST", "/api/key-chain/issuer/tenant/victim"],
        ["DELETE", "/api/verifier/oidc-clients/shop/client/victim"],
        ["PUT", "/api/other/key-chain/providers/config"],
        ["PATCH", "/elsewhere/api/tenant/victim"],
    ] as const)(
        "names no resource for %s %s, which only ends like a route",
        (method, path) => {
            expect(
                service.match(method, path, { id: "victim" }),
            ).toBeUndefined();
        },
    );

    it.each(["", 7, 0, null])("names no resource by the body ID %j", (id) => {
        expect(
            service.match("POST", "/api/issuer/credentials", { id }),
        ).toBeUndefined();
        expect(service.match("POST", "/api/key-chain", { id })).toBeUndefined();
        expect(service.match("POST", "/api/tenant", { id })).toBeUndefined();
    });

    it("names no resource by a body ID that is no text", () => {
        expect(
            service.match("POST", "/api/issuer/credentials", { id: { a: 1 } }),
        ).toBeUndefined();
        expect(
            service.match("POST", "/api/tenant", { id: ["victim"] }),
        ).toBeUndefined();
        expect(
            service.match("POST", "/api/key-chain/import", { id: {} }),
        ).toBeUndefined();
    });

    it("keeps the case of the ID, which names the resource", () => {
        expect(
            service.match("PATCH", "/api/Issuer/Credentials/PID-Card"),
        ).toMatchObject({ id: "PID-Card" });
    });

    it("reads an encoded ID as the handler receives it", () => {
        expect(
            service.match("PATCH", "/api/issuer/credentials/p%69d"),
        ).toMatchObject({ kind: "CredentialConfig", id: "pid" });
        expect(
            service.match("DELETE", "/api/key-chain/my%20key%2Fa"),
        ).toMatchObject({ kind: "KeyChain", id: "my key/a" });
        expect(service.match("PATCH", "/api/Tenant/tenant%2Da")).toMatchObject({
            kind: "Tenant",
            tenantId: "tenant-a",
        });
        expect(
            service.match("POST", "/api/client/auto%6Dation/rotate-secret"),
        ).toMatchObject({ kind: "Client", id: "automation" });
    });

    it("leaves an ID that cannot be decoded as written", () => {
        expect(
            service.match("PATCH", "/api/issuer/credentials/%E0%A4%A"),
        ).toMatchObject({ id: "%E0%A4%A" });
    });

    it("ignores bundle operations and reconciling whatever the case of the path", () => {
        expect(
            service.match("POST", "/api/Config-Bundles/import"),
        ).toBeUndefined();
        expect(
            service.match("POST", "/api/Status-Lists/Reconcile"),
        ).toBeUndefined();
    });
});

describe("configRoute", () => {
    it("matches the whole path of the route, with or without the api prefix and a trailing slash", () => {
        const route = configRoute("issuer/credentials/:id");
        for (const path of [
            "/api/issuer/credentials/pid",
            "/issuer/credentials/pid",
            "/api/issuer/credentials/pid/",
            "/API/Issuer/Credentials/pid",
        ]) {
            expect(route.exec(path)?.[1]).toBe("pid");
        }
        for (const path of [
            "/api/issuer/credentials",
            "/api/issuer/credentials/pid/more",
            "/api/other/issuer/credentials/pid",
            "/elsewhere/api/issuer/credentials/pid",
            "/api/issuer/credentials/pid//",
        ]) {
            expect(route.test(path)).toBe(false);
        }
    });

    it("captures every parameter as written", () => {
        expect(
            configRoute("tenant/:id/kms-providers/:id/move")
                .exec("/api/Tenant/Glo%20bex/kms-providers/hsm/move")
                ?.slice(1),
        ).toEqual(["Glo%20bex", "hsm"]);
    });

    it("takes the characters of a segment literally", () => {
        const route = configRoute("status-lists/a.b");
        expect(route.test("/api/status-lists/a.b")).toBe(true);
        expect(route.test("/api/status-lists/aXb")).toBe(false);
    });
});
