import type {
    AuditLogActor,
    AuditLogRequestMeta,
    RecordAuditLogInput,
} from "../../audit-log/audit-log.service.js";

/**
 * The audit entry of a key chain that was exported on its own, by
 * `GET /key-chain/{id}/export` or as its configuration document: which key
 * chain, as stored, and whether private keys were in the answer. Never the
 * keys themselves. Bundle and tenant exports hold no private key and are
 * recorded as their own actions.
 */
export function keyChainExportedEntry(input: {
    tenantId: string;
    actor: AuditLogActor;
    id: string;
    privateKey: boolean;
    requestMeta?: AuditLogRequestMeta;
}): RecordAuditLogInput {
    return {
        tenantId: input.tenantId,
        actionType: "key_chain_exported",
        actor: input.actor,
        after: { id: input.id, privateKey: input.privateKey },
        requestMeta: input.requestMeta,
    };
}
