import { createPrivateKey, createPublicKey, hkdfSync, sign } from "node:crypto";
import {
    EVENT_CHECKPOINT_TYPE,
    type EventCheckpoint,
    eventCheckpointThumbprint,
} from "@eudiplo/config-format/event-checkpoint.js";

const KEY_INFO = "eudiplo-event-register-checkpoint-key";
/** DER of an RFC 8410 PKCS #8 Ed25519 private key, up to its 32-byte seed. */
const PKCS8_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex");

/** Signs checkpoints with the key derived from the instance's root key. */
export interface CheckpointSigner {
    /** RFC 7638 thumbprint of the public key, the `kid` of every checkpoint. */
    thumbprint: string;
    /** The checkpoint as a compact JWS. */
    sign(checkpoint: EventCheckpoint): string;
}

/**
 * The checkpoint signer of a root key. The Ed25519 key is derived with HKDF,
 * so every instance signs with the same key and none is in the database.
 */
export async function checkpointSigner(
    rootKey: Buffer,
): Promise<CheckpointSigner> {
    const seed = Buffer.from(hkdfSync("sha256", rootKey, "", KEY_INFO, 32));
    const privateKey = createPrivateKey({
        key: Buffer.concat([PKCS8_PREFIX, seed]),
        format: "der",
        type: "pkcs8",
    });
    const { x } = createPublicKey(privateKey).export({ format: "jwk" });
    const jwk = { kty: "OKP", crv: "Ed25519", x: x as string } as const;
    const thumbprint = await eventCheckpointThumbprint(jwk);
    const header = encode({
        alg: "Ed25519",
        typ: EVENT_CHECKPOINT_TYPE,
        kid: thumbprint,
        jwk,
    });
    return {
        thumbprint,
        sign: (checkpoint) => {
            const input = `${header}.${encode(checkpoint)}`;
            const signature = sign(null, Buffer.from(input), privateKey);
            return `${input}.${signature.toString("base64url")}`;
        },
    };
}

function encode(value: unknown): string {
    return Buffer.from(JSON.stringify(value)).toString("base64url");
}
