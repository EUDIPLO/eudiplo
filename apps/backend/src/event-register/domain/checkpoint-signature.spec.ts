import {
    EVENT_CHECKPOINT_FORMAT,
    type EventCheckpoint,
    verifyEventCheckpoint,
} from "@eudiplo/config-format/event-checkpoint.js";
import { describe, expect, test } from "vitest";
import { checkpointSigner } from "./checkpoint-signature.js";

const checkpoint: EventCheckpoint = {
    format: EVENT_CHECKPOINT_FORMAT,
    tenantId: "acme",
    sequence: 11014,
    headHash: "ab".repeat(32),
    iat: 1798106400,
};

describe("checkpointSigner", () => {
    // Computed with Python's cryptography package. A different value here
    // changes the thumbprint that auditors have pinned.
    test("derives the documented key and signature from the root key", async () => {
        const signer = await checkpointSigner(Buffer.alloc(32, 7));
        expect(signer.thumbprint).toBe(
            "pWlL63DY-qiro3u8I7EsHsOGnEIYwd6NtGs1gFBZ36M",
        );
        expect(signer.sign(checkpoint).split(".")[2]).toBe(
            "6n77JSfFuRcbWW7YVPg1AkketPBlVPWT6QYvinLCkh_WflA3lh_PxZeoXcb9HPorSso5tVbX1s71gApG-BB8Bw",
        );
    });

    test("signs checkpoints that verify with its thumbprint only", async () => {
        const signer = await checkpointSigner(Buffer.alloc(32, 1));
        const other = await checkpointSigner(Buffer.alloc(32, 2));
        const jws = signer.sign(checkpoint);
        expect(await verifyEventCheckpoint(jws, [signer.thumbprint])).toEqual(
            checkpoint,
        );
        await expect(
            verifyEventCheckpoint(jws, [other.thumbprint]),
        ).rejects.toThrow("untrusted key");
    });
});
