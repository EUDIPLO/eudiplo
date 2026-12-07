import { BadRequestException } from "@nestjs/common";
import { describe, expect, it } from "vitest";
import {
    kmsConfigFilePath,
    kmsConfigFileSpec,
    kmsCredentialReferences,
    parseKmsConfigFile,
} from "./kms-config-file.js";

const SOURCE = "global kms.json";
const INSTANCE = { type: "instance" } as const;
const TENANT = { type: "tenant", tenantId: "tenant-a" } as const;

function kmsDocument(version: number, spec: unknown) {
    return {
        $schema: `https://eudiplo.dev/schemas/v${version}/KmsConfigFile.schema.json`,
        spec,
    };
}

describe("kmsConfigFileSpec", () => {
    it("returns a bare file unchanged", () => {
        const bare = { providers: [{ id: "db", type: "db" }] };

        expect(kmsConfigFileSpec(bare, SOURCE)).toBe(bare);
    });

    it("unwraps a v1 document into the current spec", () => {
        const spec = {
            defaultProvider: "db",
            providers: [{ id: "db", type: "db" }],
        };

        expect(kmsConfigFileSpec(kmsDocument(1, spec), SOURCE)).toEqual(spec);
    });

    it("rejects a document whose spec fails validation", () => {
        const document = kmsDocument(2, {
            providers: [{ id: "db", type: "db", algorithms: ["RS256"] }],
        });

        expect(() => kmsConfigFileSpec(document, SOURCE)).toThrow(
            BadRequestException,
        );
        expect(() => kmsConfigFileSpec(document, SOURCE)).toThrow(
            /^global kms.json: .*must be equal to one of the allowed values/,
        );
    });

    it("rejects a version newer than supported", () => {
        const document = kmsDocument(99, { providers: [] });

        expect(() => kmsConfigFileSpec(document, SOURCE)).toThrow(
            BadRequestException,
        );
        expect(() => kmsConfigFileSpec(document, SOURCE)).toThrow(
            /newer than supported version/,
        );
    });

    it("rejects unknown envelope properties", () => {
        const document = { ...kmsDocument(2, { providers: [] }), extra: 1 };

        expect(() => kmsConfigFileSpec(document, SOURCE)).toThrow(
            /Unknown configuration envelope property/,
        );
    });
});

describe("kmsConfigFilePath", () => {
    it("places the global file in the configuration folder", () => {
        expect(kmsConfigFilePath("/config")).toBe("/config/kms.json");
    });

    it("accepts a root configuration folder", () => {
        expect(kmsConfigFilePath("/", "tenant-a")).toBe("/tenant-a/kms.json");
    });

    it("places a tenant file in the tenant's folder", () => {
        expect(kmsConfigFilePath("/config", "tenant-a")).toBe(
            "/config/tenant-a/kms.json",
        );
    });

    it.each([
        "..",
        ".",
        "",
        "../other",
        "a/b",
        "/etc",
        "a/../../etc",
        "x/../victim",
        "/config/tenant-b",
        "tenant-a/",
        "a\\b",
        "a\0b",
    ])("has no file for the tenant ID %j", (tenantId) => {
        expect(kmsConfigFilePath("/config", tenantId)).toBeNull();
    });
});

describe("parseKmsConfigFile", () => {
    it("returns the content of a bare file and of a document", () => {
        const spec = { providers: [{ id: "db", type: "db" }] };

        expect(
            parseKmsConfigFile(JSON.stringify(spec), SOURCE, INSTANCE),
        ).toEqual(spec);
        expect(
            parseKmsConfigFile(
                JSON.stringify(kmsDocument(1, spec)),
                SOURCE,
                INSTANCE,
            ),
        ).toEqual(spec);
    });

    it("refuses a file that is not JSON and says where parsing stopped", () => {
        const text = '{\n    "providers": [{ "id": "db", "type": "db" }],\n}';

        expect(() => parseKmsConfigFile(text, SOURCE, INSTANCE)).toThrow(
            BadRequestException,
        );
        expect(() => parseKmsConfigFile(text, SOURCE, INSTANCE)).toThrow(
            "global kms.json: the file is not valid JSON (line 3 column 1)",
        );
    });

    it.each([
        ["text the parser quotes", "hvs.secret-token"],
        ["an empty file", ""],
    ])(
        "gives the reason without position or text of the file for %s",
        (_, text) => {
            expect(() => parseKmsConfigFile(text, SOURCE, INSTANCE)).toThrow(
                /^global kms.json: the file is not valid JSON$/,
            );
        },
    );
});

const vaultProvider = (vaultToken: string) => ({
    providers: [
        {
            id: "vault",
            type: "vault",
            vaultUrl: "https://vault.example",
            vaultToken,
        },
    ],
});

describe("kmsCredentialReferences", () => {
    it("reads a whole ${NAME} in a credential as ${env:NAME}", () => {
        for (const scope of [INSTANCE, TENANT])
            expect(
                kmsCredentialReferences(
                    vaultProvider("${EUDIPLO_TENANT_A__TOKEN}"),
                    SOURCE,
                    scope,
                ),
            ).toEqual(vaultProvider("${env:EUDIPLO_TENANT_A__TOKEN}"));
    });

    it("leaves literals, references, escapes and placeholders inside a value", () => {
        for (const token of [
            "hvs.literal",
            "${env:EUDIPLO_TENANT_A__TOKEN}",
            "${vault:kv/eudiplo/tenant-a/kms#token}",
            "$${EUDIPLO_TENANT_A__TOKEN}",
            "Bearer ${EUDIPLO_TENANT_A__TOKEN}",
        ]) {
            const spec = vaultProvider(token);
            expect(kmsCredentialReferences(spec, SOURCE, TENANT)).toBe(spec);
        }
        // A placeholder outside a credential stays a template.
        const url = {
            providers: [
                {
                    id: "vault",
                    type: "vault",
                    vaultUrl: "${EUDIPLO_TENANT_A__URL}",
                    vaultToken: "t",
                },
            ],
        };
        expect(kmsCredentialReferences(url, SOURCE, TENANT)).toBe(url);
    });

    it("refuses a default, naming the credential but not the default", () => {
        let error: unknown;
        try {
            kmsCredentialReferences(
                vaultProvider("${EUDIPLO_TENANT_A__TOKEN:hvs.default-secret}"),
                "tenant 'tenant-a' kms.json",
                TENANT,
            );
        } catch (caught) {
            error = caught;
        }
        expect(error).toBeInstanceOf(BadRequestException);
        const message = (error as Error).message;
        expect(message).toBe(
            "tenant 'tenant-a' kms.json: providers[0].vaultToken: ${EUDIPLO_TENANT_A__TOKEN} in a secret field is read when it is used and has no default; set EUDIPLO_TENANT_A__TOKEN instead of a default, or write the value",
        );
        expect(message).not.toContain("hvs.default-secret");
    });
});

describe("parseKmsConfigFile with credentials", () => {
    it("rewrites a whole ${NAME} credential of the global and a tenant file", () => {
        const text = JSON.stringify(vaultProvider("${OPERATOR_TOKEN}"));
        expect(parseKmsConfigFile(text, SOURCE, INSTANCE)).toEqual(
            vaultProvider("${env:OPERATOR_TOKEN}"),
        );
        // Whether the tenant may name it, the policy decides when it is used.
        expect(parseKmsConfigFile(text, "tenant kms.json", TENANT)).toEqual(
            vaultProvider("${env:OPERATOR_TOKEN}"),
        );
        expect(
            parseKmsConfigFile(
                JSON.stringify(
                    kmsDocument(2, vaultProvider("${OPERATOR_TOKEN}")),
                ),
                SOURCE,
                INSTANCE,
            ),
        ).toEqual(vaultProvider("${env:OPERATOR_TOKEN}"));
    });

    it("refuses a file with a default in a credential", () => {
        expect(() =>
            parseKmsConfigFile(
                JSON.stringify(vaultProvider("${OPERATOR_TOKEN:x}")),
                SOURCE,
                INSTANCE,
            ),
        ).toThrow(
            "global kms.json: providers[0].vaultToken: ${OPERATOR_TOKEN} in a secret field is read when it is used and has no default",
        );
    });
});
