import type { DeviceResponse } from "@owf/mdoc";
import {
    assertUniqueCborMapKeys,
    assertUniqueCoseMapKeys,
} from "../../../../shared/utils/cbor-map-keys.js";

/**
 * Refuses a DeviceResponse in which a map repeats a key: in the response
 * itself, in the protected headers of `IssuerAuth` and of the device
 * signature or MAC, and in the Mobile Security Object.
 *
 * @param bytes The DeviceResponse as received
 * @param deviceResponse The same DeviceResponse, decoded
 */
export function assertUniqueDeviceResponseMapKeys(
    bytes: Uint8Array,
    deviceResponse: DeviceResponse,
): void {
    assertUniqueCborMapKeys(bytes, "DeviceResponse");
    for (const document of deviceResponse.documents ?? []) {
        assertUniqueCoseMapKeys(document.issuerSigned.issuerAuth, "IssuerAuth");
        const deviceAuth = document.deviceSigned.deviceAuth;
        assertUniqueCoseMapKeys(deviceAuth.deviceSignature, "DeviceSignature");
        assertUniqueCoseMapKeys(deviceAuth.deviceMac, "DeviceMac");
    }
}
