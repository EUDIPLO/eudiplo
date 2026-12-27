import { KeyUsageType } from "../../../../crypto/key/types/key-usage-type.js";

/**
 * Why `authenticSources[].keyChainId` cannot name this key chain, or
 * undefined when it can.
 */
export function authenticSourceKeyChainRefusal(
    keyChainId: string,
    keyChain: { usageType: unknown } | null | undefined,
): string | undefined {
    return keyChain
        ? authenticSourceKeyChainUsageRefusal(keyChainId, keyChain.usageType)
        : `Key chain ${JSON.stringify(keyChainId)} does not exist in this tenant.`;
}

/**
 * Why a key chain of this usage type cannot sign the client assertions for an
 * authentic source, or undefined for usage type `access`. The key signs a JWT
 * whose claims and recipient the configuration chooses, so it must not be one
 * that signs credentials, status lists, trust lists or access tokens.
 */
export function authenticSourceKeyChainUsageRefusal(
    keyChainId: string,
    usageType: unknown,
): string | undefined {
    return usageType === KeyUsageType.Access
        ? undefined
        : `Key chain ${JSON.stringify(keyChainId)} has usage type ${JSON.stringify(usageType)}; authenticSources[].keyChainId needs a key chain with usage type "access".`;
}
