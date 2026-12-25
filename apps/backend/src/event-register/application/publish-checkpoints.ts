import {
    EVENT_CHECKPOINT_FORMAT,
    type EventCheckpoint,
    eventCheckpointFileName,
} from "@eudiplo/config-format/event-checkpoint.js";
import type { CheckpointSigner } from "../domain/checkpoint-signature.js";
import type { CheckpointRegister } from "../ports/checkpoint-register.js";
import type { CheckpointStore } from "../ports/checkpoint-store.js";

export interface PublishCheckpointsResult {
    /** Thumbprint of the key that signs, to pin when verifying. */
    thumbprint: string;
    /** Tenants whose checkpoint could not be read or stored; retried next run. */
    failed: { tenantId: string; error: unknown }[];
    /**
     * Registers that no longer hold the event this process attested before,
     * with that event's sequence.
     */
    rewritten: { tenantId: string; sequence: number }[];
}

/**
 * Signs the head of every tenant's event register and stores it outside the
 * database. Stateless across restarts and instances: the object key names
 * the head, so two instances store the same checkpoint twice, and the
 * checkpoint of a rewritten register gets a key of its own next to the old one.
 */
export class PublishCheckpoints {
    /** The heads this process stored, per tenant. */
    private readonly stored = new Map<
        string,
        { sequence: number; hash: string }
    >();
    private signer?: CheckpointSigner;

    constructor(
        private readonly register: CheckpointRegister,
        private readonly store: CheckpointStore,
        /** Asked again in the next run when it fails. */
        private readonly loadSigner: () => Promise<CheckpointSigner>,
        /** Prepended to every object key as is. */
        private readonly prefix: string,
    ) {}

    async execute(): Promise<PublishCheckpointsResult> {
        this.signer ??= await this.loadSigner();
        const signer = this.signer;
        const result: PublishCheckpointsResult = {
            thumbprint: signer.thumbprint,
            failed: [],
            rewritten: [],
        };
        // With the tenants stored before, so a register emptied in the
        // meantime is noticed.
        const tenantIds = new Set([
            ...(await this.register.tenantIds()),
            ...this.stored.keys(),
        ]);
        for (const tenantId of tenantIds) {
            try {
                await this.publish(tenantId, signer, result);
            } catch (error) {
                result.failed.push({ tenantId, error });
            }
        }
        return result;
    }

    private async publish(
        tenantId: string,
        signer: CheckpointSigner,
        result: PublishCheckpointsResult,
    ): Promise<void> {
        const head = await this.register.head(tenantId);
        const previous = this.stored.get(tenantId);
        if (
            head &&
            previous?.sequence === head.sequence &&
            previous.hash === head.hash
        )
            return;
        if (
            previous &&
            (await this.register.hashAt(tenantId, previous.sequence)) !==
                previous.hash
        ) {
            result.rewritten.push({ tenantId, sequence: previous.sequence });
            // Reported once; from here on the register as it is now counts.
            this.stored.delete(tenantId);
        }
        if (!head) return;
        const checkpoint: EventCheckpoint = {
            format: EVENT_CHECKPOINT_FORMAT,
            tenantId,
            sequence: head.sequence,
            headHash: head.hash,
            iat: Math.floor(Date.now() / 1000),
        };
        await this.store.put(
            `${this.prefix}${encodeURIComponent(tenantId)}/${eventCheckpointFileName(checkpoint)}`,
            signer.sign(checkpoint),
        );
        this.stored.set(tenantId, head);
    }
}
