import { describe, expect, it } from "vitest";
import type { SecretSource } from "../../src/platform/secrets/ports/secret-source.js";
import { reference } from "./secret-test-sources.js";

export interface SecretSourceContractSetup {
    source: SecretSource;
    /** A reference the source holds, with its value. */
    present: { reference: string; value: string };
    /** A reference the source answers it does not hold. */
    missing: string;
    /**
     * References of the source that it refuses to no scope, such as no
     * setting of EUDIPLO; defaults to `present` and `missing`.
     */
    accepted?: string[];
}

const FOREIGN: Record<string, string> = {
    env: "${vault:kv/app#token}",
    vault: "${env:APP_TOKEN}",
};

/**
 * What every SecretSource promises, and what SecretPolicy relies on: run it
 * from the spec of each adapter.
 */
export function secretSourceContract(
    name: string,
    setup: () => SecretSourceContractSetup,
): void {
    describe(`${name} (SecretSource contract)`, () => {
        const signal = () => new AbortController().signal;

        it("reads a value it holds and answers undefined for one it does not", async () => {
            const { source, present, missing } = setup();
            const value = await source.read(
                reference(present.reference),
                signal(),
            );
            expect(value?.reveal()).toBe(present.value);
            expect(
                await source.read(reference(missing), signal()),
            ).toBeUndefined();
        });

        it("refuses none of its accepted references to any scope", () => {
            const { source, present, missing, accepted } = setup();
            for (const text of accepted ?? [present.reference, missing])
                for (const scope of ["tenant", "instance"] as const)
                    expect(
                        source.refusal(reference(text), scope),
                        `${text} for ${scope}`,
                    ).toBeUndefined();
        });

        it("leaves a reference of another source to that source", () => {
            const { source } = setup();
            const foreign = reference(FOREIGN[source.type]);
            for (const scope of ["tenant", "instance"] as const)
                expect(source.refusal(foreign, scope), scope).toBeUndefined();
        });
    });
}
