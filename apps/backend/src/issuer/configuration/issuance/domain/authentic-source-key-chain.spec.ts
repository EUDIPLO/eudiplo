import { describe, expect, it } from "vitest";
import { KeyUsageType } from "../../../../crypto/key/types/key-usage-type.js";
import { authenticSourceKeyChainUsageRefusal } from "./authentic-source-key-chain.js";

describe("authenticSourceKeyChainUsageRefusal", () => {
    it("accepts only usage type access", () => {
        // Every usage type, so that one added later is refused too.
        expect(
            Object.values(KeyUsageType).filter(
                (usageType) =>
                    !authenticSourceKeyChainUsageRefusal("kc", usageType),
            ),
        ).toEqual([KeyUsageType.Access]);
        expect(authenticSourceKeyChainUsageRefusal("kc", undefined)).toContain(
            'needs a key chain with usage type "access"',
        );
    });
});
