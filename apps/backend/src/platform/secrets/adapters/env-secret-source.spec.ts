import { describe, expect, it } from "vitest";
import { secretSourceContract } from "../../../../test/secrets/secret-source.contract.js";
import {
    envSource,
    reference,
} from "../../../../test/secrets/secret-test-sources.js";

const envReference = (name: string) => reference(`\${env:${name}}`);

const source = envSource({
    SHOP_TOKEN: "token",
    EMPTY: "",
    MASTER_SECRET: "master",
});
const signal = new AbortController().signal;

describe("EnvSecretSource", () => {
    it("reads a variable and treats an empty one as unset", async () => {
        expect(
            (await source.read(envReference("SHOP_TOKEN"), signal))?.reveal(),
        ).toBe("token");
        expect(
            await source.read(envReference("EMPTY"), signal),
        ).toBeUndefined();
        expect(
            await source.read(envReference("UNSET"), signal),
        ).toBeUndefined();
    });

    it("refuses settings of EUDIPLO by name, for tenants and the instance", () => {
        expect(
            source.refusal(envReference("MASTER_SECRET"), "instance"),
        ).toMatch(/no reference can name/);
        expect(source.refusal(envReference("MASTER_SECRET"), "tenant")).toMatch(
            /no reference can name/,
        );
        expect(source.refusal(envReference("VAULT_TOKEN"), "tenant")).toMatch(
            /only the instance/,
        );
        expect(
            source.refusal(envReference("VAULT_TOKEN"), "instance"),
        ).toBeUndefined();
        expect(
            source.refusal(envReference("SHOP_TOKEN"), "tenant"),
        ).toBeUndefined();
    });

    it("refuses the settings of the Vault source to every scope", () => {
        for (const name of [
            "SECRET_VAULT_TOKEN",
            "SECRET_VAULT_SECRET_ID",
            "SECRET_VAULT_ADDRESS",
        ])
            for (const scope of ["tenant", "instance"] as const)
                expect(source.refusal(envReference(name), scope), name).toMatch(
                    /setting of EUDIPLO itself/,
                );
    });

    it("leaves variables EUDIPLO does not declare to the policy", () => {
        // Whose a variable is, the policy decides (the tenant's prefix);
        // the source refuses only settings of EUDIPLO.
        for (const scope of ["tenant", "instance"] as const)
            expect(
                source.refusal(envReference("AWS_SECRET_ACCESS_KEY"), scope),
            ).toBeUndefined();
    });
});

secretSourceContract("EnvSecretSource", () => ({
    source: envSource({ APP_TOKEN: "app-value", ACME_X: "x" }),
    present: { reference: "${env:APP_TOKEN}", value: "app-value" },
    missing: "${env:APP_UNSET}",
    accepted: ["${env:APP_TOKEN}", "${env:APP_UNSET}", "${env:ACME_X}"],
}));
