import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
    type TenantExportManifest,
    verifyTenantExportFile,
} from "@eudiplo/config-format/tenant-export.js";
import {
    ZipFileReader,
    ZipStreamWriter,
} from "@eudiplo/config-format/zip64.js";
import { INestApplication } from "@nestjs/common";
import request from "supertest";
import { App } from "supertest/types";
import { DataSource } from "typeorm";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { AuditLogEntity } from "../../src/audit-log/entities/audit-log.entity.js";
import { Role } from "../../src/auth/roles/role.enum.js";
import { CredentialWalletUnit } from "../../src/issuer/status-list/entities/credential-wallet-unit.entity.js";
import { StatusListEntity } from "../../src/issuer/status-list/entities/status-list.entity.js";
import { StatusMapping } from "../../src/issuer/status-list/entities/status-mapping.entity.js";
import { Session } from "../../src/session/entities/session.entity.js";
import { SessionLogEntry } from "../../src/session/entities/session-log-entry.entity.js";
import {
    clientToken,
    getTenantAdminToken,
    setupIssuanceTestApp,
} from "../utils.js";

/** More rows than one batch (200) of the export reads. */
const SEEDED = 450;

/** Collects a binary response body. */
function binary(
    response: NodeJS.ReadableStream,
    callback: (error: Error | null, body: Buffer) => void,
): void {
    const chunks: Buffer[] = [];
    response.on("data", (chunk: Buffer) => chunks.push(chunk));
    response.on("end", () => callback(null, Buffer.concat(chunks)));
}

async function filesOf(path: string): Promise<Map<string, string>> {
    const reader = await ZipFileReader.open(path);
    const files = new Map<string, string>();
    try {
        for (const entry of reader.entries) {
            const chunks: Buffer[] = [];
            for await (const chunk of await reader.content(entry))
                chunks.push(chunk as Buffer);
            files.set(entry.name, Buffer.concat(chunks).toString("utf8"));
        }
    } finally {
        await reader.close();
    }
    return files;
}

async function zipOf(path: string, files: Map<string, string>): Promise<void> {
    const zip = new ZipStreamWriter();
    const chunks: Uint8Array[] = [];
    for (const [name, content] of files) {
        const { header, writer } = zip.entry(name);
        chunks.push(
            header,
            ...writer.write(Buffer.from(content)),
            ...writer.end(),
        );
    }
    chunks.push(zip.finish());
    await writeFile(path, Buffer.concat(chunks));
}

describe("Tenant export", () => {
    let app: INestApplication<App>;
    let authToken: string;
    let auditorToken: string;
    let directory: string;
    let sessionId: string;
    let tenantId: string;

    beforeAll(async () => {
        const ctx = await setupIssuanceTestApp({
            extraRoles: [Role.TenantAdmin, Role.Clients],
        });
        app = ctx.app;
        authToken = ctx.authToken;
        auditorToken = await clientToken(app, authToken, "export-auditor", [
            Role.AuditRead,
        ]);
        directory = await mkdtemp(join(tmpdir(), "tenant-export-e2e-"));

        const offer = await api()
            .post("/issuer/offer")
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .send({
                response_type: "uri",
                credentialConfigurationIds: ["pid-no-key"],
                flow: "pre_authorized_code",
                reference: "export-case",
            })
            .expect(201);
        sessionId = offer.body.session;
        await api()
            .post("/legal-hold")
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .send({ reference: "export-case", reason: "hand-over check" })
            .expect(201);
        const stored = await api()
            .get(`/session/${sessionId}`)
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .expect(200);
        tenantId = stored.body.tenantId;

        // Another tenant's data must never appear in this tenant's export.
        const otherToken = await getTenantAdminToken(
            app,
            ctx.clientId,
            ctx.clientSecret,
            "export-other",
        );
        const otherSession = randomUUID();
        await app
            .get(DataSource)
            .getRepository(Session)
            .save({
                id: otherSession,
                tenantId: "export-other",
                reference: "other-tenant-case",
                credentials: [{ id: "other-tenant-case" }],
            } as unknown as Session);
        await app
            .get(DataSource)
            .getRepository(SessionLogEntry)
            .save({
                sessionId: otherSession,
                level: "info",
                message: "other-tenant-case",
            } as SessionLogEntry);
        await api()
            .post("/legal-hold")
            .trustLocalhost()
            .set("Authorization", `Bearer ${otherToken}`)
            .send({ reference: "other-tenant-case", reason: "other tenant" })
            .expect(201);

        await seed(app.get(DataSource));
    });

    /**
     * More rows than one batch for every kind of cursor: sessions (uuid),
     * session logs (joined to their session), status entries (list and
     * index) and wallet units (list, index and kind), interleaved over two
     * lists; every tenth session with evidence.
     */
    async function seed(data: DataSource): Promise<void> {
        const sessions = Array.from({ length: SEEDED }, (_, i) => ({
            id: randomUUID(),
            tenantId,
            reference: `seeded-${i}`,
            requestId: i % 10 === 0 ? `request-${i}` : undefined,
            credentials:
                i % 10 === 0
                    ? [{ id: `presented-${i}`, values: {} }]
                    : undefined,
        }));
        await data.getRepository(Session).save(sessions as Session[], {
            chunk: 100,
        });
        await data.getRepository(SessionLogEntry).save(
            sessions.map((session) => ({
                sessionId: session.id,
                level: "info",
                message: "seeded",
            })) as SessionLogEntry[],
            { chunk: 100 },
        );
        for (const id of ["seeded-a", "seeded-b"]) {
            await data.getRepository(StatusListEntity).save({
                id,
                tenantId,
                elements: [],
                stack: [],
                allocationOrder: [],
                freeCount: 0,
                bits: 1,
            } as unknown as StatusListEntity);
        }
        const entry = (i: number) => ({
            tenantId,
            statusListId: i % 2 === 0 ? "seeded-a" : "seeded-b",
            index: Math.floor(i / 2),
            sessionId: sessions[i].id,
        });
        await data.getRepository(StatusMapping).save(
            Array.from({ length: SEEDED }, (_, i) => ({
                ...entry(i),
                list: `http://localhost/status/${entry(i).statusListId}`,
                credentialConfigurationId: "pid-no-key",
            })) as StatusMapping[],
            { chunk: 100 },
        );
        await data.getRepository(CredentialWalletUnit).save(
            Array.from({ length: SEEDED }, (_, i) => ({
                ...entry(i),
                attestationKind: i % 3 === 0 ? "wallet" : "key",
                credentialConfigurationId: "pid-no-key",
                walletUnitStatusUri: "https://wallet.example/status",
                walletUnitStatusIdx: i,
                walletUnitCertificates: [],
            })) as CredentialWalletUnit[],
            { chunk: 100 },
        );
    }

    afterAll(async () => {
        await app?.close();
        if (directory) await rm(directory, { recursive: true, force: true });
    });

    const api = () => request(app.getHttpServer());

    async function download(token: string, query = ""): Promise<string> {
        const response = await api()
            .get(`/export${query}`)
            .trustLocalhost()
            .set("Authorization", `Bearer ${token}`)
            .buffer(true)
            .parse(binary)
            .expect(200)
            .expect("Content-Type", "application/zip");
        const path = join(directory, `export-${Date.now()}.zip`);
        await writeFile(path, response.body as Buffer);
        return path;
    }

    test("exports every part of the tenant, which verifies offline", async () => {
        const path = await download(authToken);

        const result = await verifyTenantExportFile(path);

        expect(result.problems).toEqual([]);
        expect(result.valid).toBe(true);
        const manifest = result.manifest as TenantExportManifest;
        expect(manifest).toMatchObject({
            format: "eudiplo-tenant-export/1",
            variant: "full",
            instanceVersion: expect.any(String),
        });
        expect(manifest.parts.map((part) => part.name)).toEqual([
            "configuration",
            "sessions",
            "session-logs",
            "evidence",
            "deferred-transactions",
            "webhook-events",
            "legal-holds",
            "status-lists",
            "status-entries",
            "bulk-revocations",
            "wallet-units",
            "certificates",
            "credential-config-versions",
            "trust-list-versions",
            "events",
            "audit-log",
        ]);
        const count = (name: string) =>
            manifest.parts.find((part) => part.name === name)?.count;
        expect(count("sessions")).toBeGreaterThanOrEqual(1);
        expect(count("legal-holds")).toBe(1);
        expect(count("configuration")).toBeGreaterThan(0);
        expect(count("certificates")).toBeGreaterThan(0);
        expect(manifest.eventRegister.headHash).toMatch(/^[0-9a-f]{64}$/);

        const files = await filesOf(path);
        const sessions = files
            .get("sessions.jsonl")!
            .trim()
            .split("\n")
            .map((line) => JSON.parse(line) as Record<string, unknown>);
        const session = sessions.find((s) => s.id === sessionId)!;
        expect(session).toMatchObject({ reference: "export-case" });
        // The offer carries the pre-authorized code; private keys never leave.
        expect(session).not.toHaveProperty("offer");
        expect(session).not.toHaveProperty("offerUrl");
        expect(files.get("sessions.jsonl")).not.toContain(
            "pre-authorized_code",
        );
        expect(files.get("certificates.jsonl")).not.toMatch(/"d":"/);
        expect(files.get("configuration.json")).not.toMatch(/"d":"/);
        for (const [name, content] of files)
            expect(content, name).not.toContain("other-tenant-case");
    });

    test("reads every row past one batch, once and in order", async () => {
        const files = await filesOf(await download(authToken));
        const records = (file: string) =>
            files
                .get(file)!
                .trim()
                .split("\n")
                .map((line) => JSON.parse(line) as Record<string, unknown>);
        const sessions = records("sessions.jsonl");
        expect(
            sessions.filter((s) => String(s.reference).startsWith("seeded-")),
        ).toHaveLength(SEEDED);
        expect(new Set(sessions.map((s) => s.id)).size).toBe(sessions.length);

        const logs = records("session-logs.jsonl");
        expect(logs.filter((l) => l.message === "seeded")).toHaveLength(SEEDED);
        expect(new Set(logs.map((l) => l.id)).size).toBe(logs.length);

        const entries = records("status-entries.jsonl").filter((e) =>
            String(e.statusListId).startsWith("seeded-"),
        );
        expect(entries).toHaveLength(SEEDED);
        // Ordered by list, then index as a number.
        for (let i = 1; i < entries.length; i++) {
            const [a, b] = [entries[i - 1], entries[i]];
            expect(
                String(a.statusListId) < String(b.statusListId) ||
                    (a.statusListId === b.statusListId &&
                        Number(a.index) < Number(b.index)),
            ).toBe(true);
        }

        const units = records("wallet-units.jsonl");
        expect(units).toHaveLength(SEEDED);
        expect(
            new Set(
                units.map(
                    (u) => `${u.statusListId}/${u.index}/${u.attestationKind}`,
                ),
            ).size,
        ).toBe(SEEDED);

        const evidence = records("evidence.jsonl");
        expect(evidence).toHaveLength(SEEDED / 10);
        expect(evidence[0].credentials).toEqual([
            expect.objectContaining({
                id: expect.stringMatching(/^presented-/),
            }),
        ]);
    });

    test("records each export in the audit log", async () => {
        const exports = async () =>
            (
                await api()
                    .get("/admin/audit-logs?actionType=tenant_exported")
                    .trustLocalhost()
                    .set("Authorization", `Bearer ${authToken}`)
                    .expect(200)
            ).body;
        const before = await exports();
        const countOf = (body: unknown) =>
            ((body as { items?: unknown[] }).items ?? (body as unknown[]))
                .length;
        await download(auditorToken);
        expect(countOf(await exports())).toBe(countOf(before) + 1);
        await download(authToken);
        const audit = await api()
            .get("/admin/audit-logs?actionType=tenant_exported")
            .trustLocalhost()
            .set("Authorization", `Bearer ${authToken}`)
            .expect(200);
        const entries = (audit.body.items ?? audit.body) as {
            actionType: string;
            after: Record<string, unknown>;
        }[];
        expect(countOf(audit.body)).toBe(countOf(before) + 2);
        expect(entries.map((entry) => entry.after.variant)).toEqual(
            expect.arrayContaining(["full", "audit"]),
        );
        expect(
            entries.every((entry) => entry.actionType === "tenant_exported"),
        ).toBe(true);
    });

    test("rejects an export whose sessions file was changed", async () => {
        const path = await download(authToken);
        const files = await filesOf(path);
        files.set(
            "sessions.jsonl",
            files.get("sessions.jsonl")!.replace("export-case", "exporx-case"),
        );
        const tampered = join(directory, "tampered.zip");
        await zipOf(tampered, files);

        const result = await verifyTenantExportFile(tampered);

        expect(result.valid).toBe(false);
        expect(
            result.parts.find((part) => part.name === "sessions")?.problems,
        ).toEqual(["sha256"]);
    });

    test("gives audit:read the audit variant and refuses it the full one", async () => {
        const path = await download(auditorToken);
        const result = await verifyTenantExportFile(path);
        expect(result.valid).toBe(true);
        expect(result.manifest?.variant).toBe("audit");
        expect(result.manifest?.parts.map((part) => part.name)).toEqual([
            "legal-holds",
            "events",
            "audit-log",
        ]);

        await api()
            .get("/export?variant=full")
            .trustLocalhost()
            .set("Authorization", `Bearer ${auditorToken}`)
            .expect(403);
        await api()
            .get("/export?variant=everything")
            .trustLocalhost()
            .set("Authorization", `Bearer ${auditorToken}`)
            .expect(400);
    });

    test("leaves out the audit log of a deleted tenant that had the ID", async () => {
        const root = await api()
            .post("/api/oauth2/token")
            .trustLocalhost()
            .send({
                grant_type: "client_credentials",
                client_id: process.env.AUTH_CLIENT_ID,
                client_secret: process.env.AUTH_CLIENT_SECRET,
            })
            .expect(201);
        const create = () =>
            getTenantAdminToken(
                app,
                process.env.AUTH_CLIENT_ID!,
                process.env.AUTH_CLIENT_SECRET!,
                "reused",
            );
        const auditLogOf = async (token: string) =>
            (await filesOf(await download(token, "?variant=audit")))
                .get("audit-log.jsonl")!
                .trim()
                .split("\n")
                .map((line) => JSON.parse(line));
        const actionsOf = (entries: { actionType: string }[]) =>
            entries.map((entry) => entry.actionType).sort();

        const old = await create();
        await clientToken(app, old, "reused-shop", [Role.AuditRead]);
        expect(actionsOf(await auditLogOf(old))).toEqual([
            "client_created",
            "tenant_created",
            "tenant_exported",
        ]);
        await api()
            .delete("/tenant/reused")
            .trustLocalhost()
            .set("Authorization", `Bearer ${root.body.access_token}`)
            .expect(204);

        const entries = await auditLogOf(await create());

        expect(actionsOf(entries)).toEqual([
            "tenant_created",
            "tenant_exported",
        ]);
        expect(entries[0]).not.toHaveProperty("formerTenant");
        // The old entries stay in the database.
        expect(
            await app
                .get(DataSource)
                .getRepository(AuditLogEntity)
                .countBy({ tenantId: "reused", formerTenant: true }),
        ).toBe(4);
    });
});
