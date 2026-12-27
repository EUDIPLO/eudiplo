import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import KeycloakAdminClient from "@keycloak/keycloak-admin-client";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { getRepositoryToken } from "@nestjs/typeorm";
import request from "supertest";
import type { App } from "supertest/types";
import {
    GenericContainer,
    type StartedTestContainer,
    Wait,
} from "testcontainers";
import type { Repository } from "typeorm";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { AllExceptionsFilter } from "../../src/all-exceptions.filter.js";
import { ClientEntity } from "../../src/auth/client/entities/client.entity.js";
import { Role } from "../../src/auth/roles/role.enum.js";
import { USERS_PROVIDER } from "../../src/auth/user/user.provider.js";
import { createAppValidationPipe } from "../../src/shared/common/zod/zod-schema.util.js";
import { describeWithContainers } from "../container-runtime.js";

const REALM = "eudiplo";
const PASSWORD = "correct-horse-battery";
const ROOT = { id: "root", secret: "root-secret" };
/** `tenant_id` as a prepared realm may declare it. */
const USER_EDITABLE_TENANT = {
    name: "tenant_id",
    displayName: "Organization",
    validations: { length: { max: 40 } },
    permissions: { view: ["admin", "user"], edit: ["admin", "user"] },
    multivalued: false,
};

/**
 * What binds people and clients to a tenant, against a real Keycloak: nobody
 * gets into another tenant, reaches its accounts, or gets into a tenant
 * created with the ID of a deleted one.
 */
describeWithContainers("Keycloak: tenants and their accounts (e2e)", () => {
    let container: StartedTestContainer;
    let kc: KeycloakAdminClient;
    let app: INestApplication<App>;
    let folder: string;
    let issuer: string;

    const http = () => request(app.getHttpServer());
    const as = (token: string) => ({ Authorization: `Bearer ${token}` });

    /** Keycloak's answer to a token request. */
    async function tokenResponse(form: Record<string, string>) {
        const response = await fetch(
            `${issuer}/protocol/openid-connect/token`,
            { method: "POST", body: new URLSearchParams(form) },
        );
        const body = (await response.json()) as { access_token?: string };
        return { status: response.status, token: body.access_token ?? "" };
    }
    const clientLogin = (id: string, secret: string) =>
        tokenResponse({
            grant_type: "client_credentials",
            client_id: id,
            client_secret: secret,
        });
    const personLogin = (username: string) =>
        tokenResponse({
            grant_type: "password",
            client_id: "eudiplo-ui",
            username,
            password: PASSWORD,
        });
    const root = async () =>
        as((await clientLogin(ROOT.id, ROOT.secret)).token);

    const createTenant = async (id: string, roles?: Role[]) =>
        http()
            .post("/tenant")
            .set(await root())
            .send({ id, name: id, roles });
    const deleteTenant = async (id: string) =>
        http()
            .delete(`/tenant/${id}`)
            .set(await root());

    /** A person as an administrator adds one in Keycloak. */
    async function addPerson(
        username: string,
        attributes: Record<string, string[]>,
        roles: string[] = [],
    ): Promise<string> {
        const { id } = await kc.users.create({
            username,
            email: `${username}@example.com`,
            firstName: username,
            lastName: "Test",
            enabled: true,
            attributes,
            credentials: [
                { type: "password", value: PASSWORD, temporary: false },
            ],
        });
        const realmRoles = await kc.roles.find();
        await kc.users.addRealmRoleMappings({
            id,
            roles: realmRoles
                .filter((role) => roles.includes(role.name!))
                .map((role) => ({ id: role.id!, name: role.name! })),
        });
        return id;
    }
    /** A person sets their own tenant in Keycloak's account console. */
    async function editOwnTenant(username: string, tenantId: string) {
        const login = await tokenResponse({
            grant_type: "password",
            client_id: "eudiplo-ui",
            username,
            password: PASSWORD,
            scope: "openid",
        });
        return fetch(`${issuer}/account/`, {
            method: "POST",
            headers: {
                ...as(login.token),
                "Content-Type": "application/json",
                Accept: "application/json",
            },
            body: JSON.stringify({
                username,
                email: `${username}@example.com`,
                firstName: username,
                lastName: "Test",
                attributes: { tenant_id: [tenantId] },
            }),
        });
    }
    const person = async (username: string) =>
        (await kc.users.find({ username, exact: true }))[0];
    const kcClient = async (clientId: string) =>
        (await kc.clients.find({ clientId }))[0];

    beforeAll(async () => {
        container = await new GenericContainer(
            "quay.io/keycloak/keycloak:26.8.2",
        )
            .withEnvironment({
                KC_BOOTSTRAP_ADMIN_USERNAME: "admin",
                KC_BOOTSTRAP_ADMIN_PASSWORD: "admin",
            })
            .withCommand(["start-dev"])
            .withExposedPorts(8080)
            .withWaitStrategy(Wait.forHttp("/realms/master", 8080))
            .withStartupTimeout(150_000)
            .start();
        const baseUrl = `http://127.0.0.1:${container.getMappedPort(8080)}`;
        issuer = `${baseUrl}/realms/${REALM}`;

        kc = new KeycloakAdminClient({ baseUrl, realmName: "master" });
        await kc.auth({
            grantType: "password",
            clientId: "admin-cli",
            username: "admin",
            password: "admin",
        });
        // A long session, as the admin token of this test is not refreshed.
        await kc.realms.update(
            { realm: "master" },
            { accessTokenLifespan: 3600 },
        );
        await kc.auth({
            grantType: "password",
            clientId: "admin-cli",
            username: "admin",
            password: "admin",
        });
        await kc.realms.create({ realm: REALM, enabled: true });
        kc.setConfig({ realmName: REALM });

        // The admin client, as the Keycloak guide sets it up.
        const admin = await kc.clients.create({
            clientId: "eudiplo-admin",
            secret: "admin-secret",
            serviceAccountsEnabled: true,
            standardFlowEnabled: false,
            attributes: { "client_credentials.use_refresh_token": "true" },
        });
        const account = await kc.clients.getServiceAccountUser(admin);
        const management = await kcClient("realm-management");
        const realmAdmin = await kc.clients.findRole({
            id: management.id!,
            roleName: "realm-admin",
        });
        await kc.users.addClientRoleMappings({
            id: account.id!,
            clientUniqueId: management.id!,
            roles: [{ id: realmAdmin!.id!, name: "realm-admin" }],
        });
        // Keycloak 26.8 gives only tokens with this scope access to its
        // admin API.
        const adminApi = (await kc.clientScopes.find()).find(
            (scope) => scope.name === "kc-admin-api",
        );
        await kc.clients.addDefaultClientScope({
            id: admin.id,
            clientScopeId: adminApi!.id!,
        });

        // Declared before the first start, so that users can edit it.
        await kc.users.updateProfile({
            ...(await kc.users.getProfile()),
            attributes: [
                ...(await kc.users.getProfile()).attributes!,
                USER_EDITABLE_TENANT,
            ],
        });

        folder = mkdtempSync(join(tmpdir(), "eudiplo-keycloak-"));
        vi.stubEnv("FOLDER", folder);
        vi.stubEnv("OIDC", issuer);
        vi.stubEnv("OIDC_CLIENT_ID", "eudiplo-admin");
        vi.stubEnv("OIDC_CLIENT_SECRET", "admin-secret");
        vi.stubEnv("OIDC_UI_URL", "http://localhost:4200");
        vi.stubEnv("AUTH_CLIENT_ID", ROOT.id);
        vi.stubEnv("AUTH_CLIENT_SECRET", ROOT.secret);
        vi.stubEnv("CONFIG_IMPORT_MODE", "disabled");
        // AppModule reads the environment when it is imported.
        const { AppModule } = await import("../../src/app.module.js");
        const module = await Test.createTestingModule({
            imports: [AppModule],
        }).compile();
        app = module.createNestApplication();
        app.useGlobalPipes(createAppValidationPipe());
        app.useGlobalFilters(new AllExceptionsFilter());
        await app.init();

        // People sign in here with their password instead of in a browser.
        const ui = await kcClient("eudiplo-ui");
        await kc.clients.update(
            { id: ui.id! },
            { ...ui, directAccessGrantsEnabled: true },
        );
        await kc.clients.addProtocolMapper(
            { id: ui.id! },
            {
                name: "tenant_id",
                protocol: "openid-connect",
                protocolMapper: "oidc-usermodel-attribute-mapper",
                config: {
                    "user.attribute": "tenant_id",
                    "claim.name": "tenant_id",
                    "jsonType.label": "String",
                    "access.token.claim": "true",
                },
            },
        );
    }, 240_000);

    afterAll(async () => {
        await app?.close();
        await container?.stop();
        vi.unstubAllEnvs();
        if (folder) rmSync(folder, { recursive: true, force: true });
    });

    test("admits nobody of a deleted tenant to a tenant with the same ID", async () => {
        const created = await createTenant("acme", [Role.TenantAdmin]);
        expect(created.status).toBe(201);
        const oldSecret = created.body.client.clientSecret as string;
        await addPerson("alice", { tenant_id: ["acme"] }, [Role.TenantAdmin]);
        const alice = await personLogin("alice");
        const machine = await clientLogin("acme-admin", oldSecret);
        await http().get("/client").set(as(alice.token)).expect(200);
        await http().get("/client").set(as(machine.token)).expect(200);
        // Leaves an entry only the old tenant may read.
        await http()
            .post("/client")
            .set(as(machine.token))
            .send({ clientId: "acme-shop", roles: [Role.IssuanceOffer] })
            .expect(201);

        expect((await deleteTenant("acme")).status).toBe(204);
        expect(await person("alice")).toBeUndefined();
        expect(await kcClient("acme-admin")).toBeUndefined();
        expect(await kcClient("acme-shop")).toBeUndefined();

        // iat has whole seconds: the new tenant starts in a later one.
        await new Promise((resolve) => setTimeout(resolve, 1100));
        const again = await createTenant("acme", [Role.TenantAdmin]);
        expect(again.status).toBe(201);
        const newSecret = again.body.client.clientSecret as string;
        expect(newSecret).toEqual(expect.any(String));
        expect(newSecret).not.toBe(oldSecret);

        expect((await personLogin("alice")).status).not.toBe(200);
        expect((await clientLogin("acme-admin", oldSecret)).status).toBe(401);
        // Both tokens are from before and have not expired.
        await http().get("/client").set(as(alice.token)).expect(401);
        await http().get("/client").set(as(machine.token)).expect(401);

        const fresh = await clientLogin("acme-admin", newSecret);
        const log = await http()
            .get("/admin/audit-logs")
            .set(as(fresh.token))
            .expect(200);
        expect(
            log.body.map((entry: { actionType: string }) => entry.actionType),
        ).toEqual(["tenant_created"]);
        expect(log.body[0]).not.toHaveProperty("formerTenant");
    });

    test("leaves people and clients of other tenants and applications", async () => {
        await createTenant("beta", [Role.TenantAdmin]);
        await createTenant("beta2", [Role.TenantAdmin]);
        await addPerson("bob", { tenant_id: ["beta2"] });
        // Keycloak's attribute search ignores case.
        await addPerson("carol", { tenant_id: ["BETA"] });
        await addPerson("dave", {});
        await kc.clients.create({ clientId: "other-app" });

        expect((await deleteTenant("beta")).status).toBe(204);

        for (const username of ["bob", "carol", "dave"])
            expect(await person(username)).toBeDefined();
        for (const clientId of ["beta2-admin", "other-app", "eudiplo-ui"])
            expect(await kcClient(clientId)).toBeDefined();
        expect(await kcClient("beta-admin")).toBeUndefined();
    });

    test("only takes the tenant from a person with rights beyond it", async () => {
        await createTenant("gamma");
        await addPerson("olga", { tenant_id: ["gamma"] }, [Role.Tenants]);
        // Gets the role of another application from a group.
        await addPerson("kim", { tenant_id: ["gamma"] }, []);
        const shop = await kc.clients.create({ clientId: "group-shop" });
        await kc.clients.createRole({ id: shop.id, name: "buyer" });
        const buyer = await kc.clients.findRole({
            id: shop.id,
            roleName: "buyer",
        });
        const group = await kc.groups.create({ name: "buyers" });
        await kc.groups.addClientRoleMappings({
            id: group.id,
            clientUniqueId: shop.id,
            roles: [{ id: buyer!.id!, name: "buyer" }],
        });
        await kc.users.addToGroup({
            id: (await person("kim")).id!,
            groupId: group.id,
        });

        expect((await deleteTenant("gamma")).status).toBe(204);

        const olga = await person("olga");
        expect(olga.attributes?.tenant_id).toBeUndefined();
        expect(olga.email).toBe("olga@example.com");
        expect((await person("kim")).attributes?.tenant_id).toBeUndefined();
        const { token } = await personLogin("olga");
        await http().get("/tenant").set(as(token)).expect(200);
    });

    test("keeps the tenant when Keycloak fails halfway, and the delete can be repeated", async () => {
        await createTenant("delta", [Role.TenantAdmin]);
        await addPerson("erin", { tenant_id: ["delta"] });
        await addPerson("frank", { tenant_id: ["delta"] });
        const { kc: adapter } = app.get(USERS_PROVIDER) as unknown as {
            kc: KeycloakAdminClient;
        };
        const { token: erin } = await personLogin("erin");
        const asErin = async () =>
            (await http().get("/auth/me").set(as(erin))).status;
        expect(await asErin()).toBe(200);
        // iat has whole seconds.
        await new Promise((resolve) => setTimeout(resolve, 1100));
        const del = adapter.users.del;
        let calls = 0;
        let during: number | undefined;
        adapter.users.del = async (payload) => {
            if (++calls === 2) {
                during = await asErin();
                throw new TypeError("fetch failed");
            }
            return del(payload);
        };
        try {
            const failed = await deleteTenant("delta");
            expect(failed.status).toBe(502);
            // The tenant cannot create accounts while they are removed.
            expect(during).toBe(401);
            // Her account may be gone, so only new tokens are accepted.
            expect(await asErin()).toBe(401);
            const left = (await person("erin")) ? "erin" : "frank";
            const { token } = await personLogin(left);
            await http().get("/auth/me").set(as(token)).expect(200);
            expect(failed.body.message).toContain("was not deleted");
        } finally {
            adapter.users.del = del;
        }
        await http()
            .get("/tenant/delta")
            .set(await root())
            .expect(200);

        expect((await deleteTenant("delta")).status).toBe(204);
        expect(await person("erin")).toBeUndefined();
        expect(await person("frank")).toBeUndefined();
        expect((await createTenant("delta")).status).toBe(201);
    });

    test("refuses a tenant ID that still has people in Keycloak until they are removed", async () => {
        // As a delete by an earlier version left them.
        await addPerson("grace", { tenant_id: ["epsilon"] });

        const refused = await createTenant("epsilon", [Role.TenantAdmin]);
        expect(refused.status).toBe(409);
        expect(refused.body.message).toContain("1 user");
        await http()
            .get("/tenant/epsilon")
            .set(await root())
            .expect(404);

        expect((await deleteTenant("epsilon")).status).toBe(204);
        expect((await createTenant("epsilon")).status).toBe(201);
        expect(await person("grace")).toBeUndefined();
    });

    test("gives the admin client a new secret when an existing tenant is created again", async () => {
        const first = await createTenant("zeta", [Role.TenantAdmin]);
        const second = await createTenant("zeta", [Role.TenantAdmin]);

        const secret = second.body.client.clientSecret as string;
        expect(secret).toEqual(expect.any(String));
        expect(
            (await clientLogin("zeta-admin", first.body.client.clientSecret))
                .status,
        ).toBe(401);
        expect((await clientLogin("zeta-admin", secret)).status).toBe(200);
    });

    test("takes the edit permission for tenant_id from users at startup", async () => {
        const { attributes } = await kc.users.getProfile();
        expect(attributes?.find(({ name }) => name === "tenant_id")).toEqual({
            ...USER_EDITABLE_TENANT,
            permissions: { view: ["admin", "user"], edit: ["admin"] },
        });

        await addPerson("mallory", { tenant_id: ["eta"] });
        const edited = await editOwnTenant("mallory", "theta");
        expect(edited.status).toBe(400);
        expect((await person("mallory")).attributes?.tenant_id).toEqual([
            "eta",
        ]);
    });

    test("answers for an account outside the tenant as for an unknown one", async () => {
        const created = await createTenant("iota", [Role.TenantAdmin]);
        const admin = as(
            (await clientLogin("iota-admin", created.body.client.clientSecret))
                .token,
        );
        await createTenant("kappa", [Role.TenantAdmin]);
        const ivan = await addPerson("ivan", { tenant_id: ["kappa"] });
        const serviceAccount = async (clientId: string) =>
            (
                await kc.clients.getServiceAccountUser({
                    id: (await kcClient(clientId)).id!,
                })
            ).id!;
        const own = await serviceAccount("iota-admin");

        for (const id of [
            "00000000-0000-4000-8000-000000000000",
            ivan,
            await serviceAccount("kappa-admin"),
            own,
        ]) {
            for (const answer of [
                await http().get(`/user/${id}`).set(admin),
                await http()
                    .patch(`/user/${id}`)
                    .set(admin)
                    .send({ enabled: false }),
            ]) {
                expect(answer.status).toBe(404);
                expect(answer.body.message).toBe("User not found");
            }
            const deleted = await http().delete(`/user/${id}`).set(admin);
            expect(deleted.status).toBe(204);
        }
        expect((await person("ivan")).enabled).toBe(true);
        expect(await serviceAccount("iota-admin")).toBe(own);
    });

    test("leaves a client that only EUDIPLO's record gives to the tenant until the operator marks it", async () => {
        const created = await createTenant("lambda", [Role.TenantAdmin]);
        const admin = as(
            (
                await clientLogin(
                    "lambda-admin",
                    created.body.client.clientSecret,
                )
            ).token,
        );
        const { id } = await kc.clients.create({
            clientId: "web-shop",
            secret: "shop-secret",
            serviceAccountsEnabled: true,
        });
        // As the built-in server left it, where the tenant chose the ID.
        await app
            .get<Repository<ClientEntity>>(getRepositoryToken(ClientEntity))
            .save({
                clientId: "web-shop",
                roles: [Role.IssuanceOffer],
                tenant: { id: "lambda" },
            });

        for (const answer of [
            await http().post("/client/web-shop/rotate-secret").set(admin),
            await http()
                .post("/client/web-shop/rotate-secret")
                .set(await root()),
            await http()
                .patch("/client/web-shop")
                .set(admin)
                .send({ roles: [Role.TenantAdmin] }),
            await http().delete("/client/web-shop").set(admin),
        ]) {
            expect(answer.status).toBe(409);
            expect(answer.body.message).toContain("not marked");
            expect(answer.body.message).not.toContain("lambda");
        }
        // A bundle that also changes another client is refused as a whole.
        const { body: bundle } = await http()
            .get("/config-bundles/export")
            .set(admin)
            .expect(200);
        bundle.manifest.resources = bundle.manifest.resources.filter(
            (entry: { kind: string }) => entry.kind === "Client",
        );
        bundle.documents = bundle.documents.filter(
            (document: { spec: { clientId?: string } }) =>
                document.spec.clientId,
        );
        for (const document of bundle.documents) {
            document.spec.description = "changed by a bundle";
            // Newer than the rotation below.
            document.metadata.generation = 10;
            // The export names a variable this instance does not have.
            delete document.spec.secret;
            bundle.manifest.resources.find(
                (entry: { id: string }) => entry.id === document.spec.clientId,
            ).sha256 = createHash("sha256")
                .update(JSON.stringify(document))
                .digest("hex");
        }
        const plan = () =>
            http()
                .post("/config-bundles/plan?mode=upsert")
                .set(admin)
                .send(bundle);
        const importBundle = (fingerprint: string) =>
            http()
                .post(
                    `/config-bundles/import?mode=upsert&planFingerprint=${fingerprint}`,
                )
                .set(admin)
                .send(bundle);
        const descriptions = async () =>
            (await http().get("/client").set(admin).expect(200)).body
                .map((client: { description?: string }) => client.description)
                .filter((text?: string) => text === "changed by a bundle");
        for (const answer of [
            await plan(),
            await importBundle("0".repeat(64)),
        ]) {
            expect(answer.status).toBe(409);
            expect(answer.body.message).toContain("not marked");
        }
        expect(await descriptions()).toHaveLength(0);
        expect((await clientLogin("web-shop", "shop-secret")).status).toBe(200);

        // What the guide tells the operator to do.
        await kc.clients.update(
            { id },
            {
                ...(await kc.clients.findOne({ id })),
                attributes: { tenant_id: "lambda" },
            },
        );
        await http()
            .post("/client/web-shop/rotate-secret")
            .set(admin)
            .expect(201);
        expect((await clientLogin("web-shop", "shop-secret")).status).toBe(401);
        const planned = await plan();
        expect(planned.status, JSON.stringify(planned.body)).toBe(201);
        const imported = await importBundle(planned.body.planFingerprint);
        expect(imported.status, JSON.stringify(imported.body)).toBe(201);
        expect(await descriptions()).toHaveLength(2);
        expect((await deleteTenant("lambda")).status).toBe(204);
        expect(await kcClient("web-shop")).toBeUndefined();
    });

    test("deletes a tenant with a record of another application's client without that client", async () => {
        await createTenant("mu");
        await kc.clients.create({ clientId: "crm" });
        await app
            .get<Repository<ClientEntity>>(getRepositoryToken(ClientEntity))
            .save({
                clientId: "crm",
                roles: [Role.IssuanceOffer],
                tenant: { id: "mu" },
            });

        expect((await deleteTenant("mu")).status).toBe(204);
        expect(await kcClient("crm")).toBeDefined();
    });

    // The last three change the user profile of the realm.
    test("declares tenant_id for admins only when the realm does not", async () => {
        const profile = await kc.users.getProfile();
        await kc.users.updateProfile({
            ...profile,
            unmanagedAttributePolicy: "ENABLED" as never,
            attributes: profile.attributes!.filter(
                ({ name }) => name !== "tenant_id",
            ),
        });
        // Why EUDIPLO warns: the value stays when the attribute is declared.
        await addPerson("peggy", { tenant_id: ["nu"] });
        expect((await editOwnTenant("peggy", "pi")).status).toBe(204);

        await app.get(USERS_PROVIDER).onModuleInit();

        expect(
            (await kc.users.getProfile()).attributes?.find(
                ({ name }) => name === "tenant_id",
            ),
        ).toMatchObject({ permissions: { view: ["admin"], edit: ["admin"] } });
        expect((await person("peggy")).attributes?.tenant_id).toEqual(["pi"]);
        expect((await editOwnTenant("peggy", "nu")).status).toBe(400);
        const created = await createTenant("nu", [Role.TenantAdmin]);
        const admin = as(
            (await clientLogin("nu-admin", created.body.client.clientSecret))
                .token,
        );
        const user = await http()
            .post("/user")
            .set(admin)
            .send({ username: "nadia", roles: [Role.IssuanceOffer] });
        expect(user.status, JSON.stringify(user.body)).toBe(201);
        await http().get(`/user/${user.body.id}`).set(admin).expect(200);
        expect((await person("nadia")).attributes?.tenant_id).toEqual(["nu"]);
    });

    test("creates no user while Keycloak does not keep the tenant", async () => {
        const created = await createTenant("rho", [Role.TenantAdmin]);
        const admin = as(
            (await clientLogin("rho-admin", created.body.client.clientSecret))
                .token,
        );
        const editors = async (edit: string[]) => {
            const profile = await kc.users.getProfile();
            await kc.users.updateProfile({
                ...profile,
                attributes: profile.attributes!.map((attribute) =>
                    attribute.name === "tenant_id"
                        ? {
                              ...attribute,
                              permissions: { ...attribute.permissions, edit },
                          }
                        : attribute,
                ),
            });
        };
        const create = async () =>
            http()
                .post("/user")
                .set(admin)
                .send({ username: "rupert", roles: [Role.IssuanceOffer] });

        await editors([]);
        const refused = await create();
        expect(refused.status, JSON.stringify(refused.body)).toBe(502);
        expect(refused.body.message).toContain("'tenant_id'");
        expect(await person("rupert")).toBeUndefined();

        await editors(["admin"]);
        expect((await create()).status).toBe(201);
    });

    test("does not start while people can edit tenant_id outside its client scopes", async () => {
        await addPerson("oscar", { tenant_id: ["xi"] });
        const profile = await kc.users.getProfile();
        await kc.users.updateProfile({
            ...profile,
            unmanagedAttributePolicy: "ENABLED" as never,
            attributes: profile.attributes!.map((attribute) =>
                attribute.name === "tenant_id"
                    ? { ...attribute, selector: { scopes: ["phone"] } }
                    : attribute,
            ),
        });
        // Why: Keycloak lets a person change the tenant here.
        expect((await editOwnTenant("oscar", "omicron")).status).toBe(204);
        expect((await person("oscar")).attributes?.tenant_id).toEqual([
            "omicron",
        ]);

        await expect(app.get(USERS_PROVIDER).onModuleInit()).rejects.toThrow(
            /Users can change their own tenant/,
        );
    });
});
