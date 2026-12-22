import Joi from "joi";
import { PrivateTargets } from "./domain/private-targets.js";

/**
 * Validation schema for outbound webhook configuration
 */
export const WEBHOOK_VALIDATION_SCHEMA = Joi.object({
    OUTBOUND_URL_ALLOW_HTTP: Joi.boolean()
        .default(false)
        .description(
            "Allow HTTP (non-TLS) for outbound calls (webhooks, attribute providers, issuer and schema metadata imports, trust lists, status lists, the S3 endpoints status lists are pushed to, federation entities and the federation trust engine, the EUDI Hub and the issuing CA of its access certificates, external authorization servers, the upstream provider of a chained authorization server and the KMS providers of a tenant kms.json). CRLs may always use HTTP. Also lets the federation entity ID of a tenant (federation.entityId) be an http URL. Enable it for local development against HTTP endpoints.",
        )
        .meta({ group: "webhook", order: 10 }),
    OUTBOUND_URL_ALLOW_PRIVATE_NETWORK: Joi.boolean()
        .default(false)
        .description(
            "Allow outbound calls (webhooks, attribute providers, metadata imports, trust lists, status lists, federation entities and the federation trust engine, CRLs, the EUDI Hub and the issuing CA of its access certificates, external authorization servers, the upstream provider of a chained authorization server and the KMS providers of a tenant kms.json) to non-public addresses: private, loopback, link-local, carrier-grade NAT, reserved and the other ranges listed in the security model, for local development. To reach single services in your network, list them in OUTBOUND_URL_ALLOWED_PRIVATE_TARGETS instead. The address actually connected to is checked as well (DNS rebinding protection). EUDIPLO's own PUBLIC_URL and INTERNAL_URL are always reachable for trust lists, status lists, CRLs, federation entity configurations and subordinate statements and authorization server keys.",
        )
        .meta({ group: "webhook", order: 20 }),
    OUTBOUND_URL_ALLOWED_HOSTS: Joi.string()
        .allow("")
        .optional()
        .description(
            "Comma-separated hostname allowlist for outbound calls (webhooks, attribute providers, metadata imports, trust lists, status lists, federation entities and the federation trust engine, CRLs, the EUDI Hub and the issuing CA of its access certificates, external and upstream authorization servers, the KMS providers of a tenant kms.json; supports exact host and subdomains). When set, other hosts are rejected. Listed hosts still need HTTPS and public addresses unless OUTBOUND_URL_ALLOW_HTTP or OUTBOUND_URL_ALLOW_PRIVATE_NETWORK is set, or OUTBOUND_URL_ALLOWED_PRIVATE_TARGETS names the target.",
        )
        .meta({ group: "webhook", order: 30 }),
    OUTBOUND_URL_ALLOWED_PRIVATE_TARGETS: Joi.string()
        .allow("")
        .optional()
        .custom((value: string) => {
            PrivateTargets.parse(value);
            return value;
        })
        .description(
            "Comma-separated host names (each with its subdomains), IP addresses and CIDR ranges that outbound calls may reach although they are not public, e.g. attributes.default.svc.cluster.local,10.20.0.0/16. All other non-public addresses stay blocked, and public hosts are not affected. A host name covers the private and loopback addresses it resolves to; link-local, carrier-grade NAT and cloud metadata addresses must be listed as addresses, and localhost by name. Listed targets still need HTTPS unless OUTBOUND_URL_ALLOW_HTTP is set, except for CRLs, and, when OUTBOUND_URL_ALLOWED_HOSTS is set, must be in that list too. An invalid entry stops the startup. Without effect when OUTBOUND_URL_ALLOW_PRIVATE_NETWORK is set.",
        )
        .meta({ group: "webhook", order: 35 }),
    WEBHOOK_RETRY_WINDOW: Joi.number()
        .integer()
        .min(60)
        .default(72 * 60 * 60)
        .description(
            "How long, in seconds, EUDIPLO retries a webhook event that the receiver did not answer with 2xx, with exponential backoff from 10 seconds up to one hour between attempts. When the window of an event of a webhook endpoint ends, the event fails and the endpoint is paused until it is resumed (POST /api/issuer/webhook-endpoints/{id}/resume).",
        )
        .meta({ group: "webhook", order: 40 }),
    WEBHOOK_EVENT_RETENTION: Joi.number()
        .integer()
        .min(Joi.ref("WEBHOOK_RETRY_WINDOW"))
        .default(7 * 24 * 60 * 60)
        .description(
            "How long, in seconds, webhook events are kept for the event API (GET /api/webhook-events), delivered or not, independent of the session retention. At least WEBHOOK_RETRY_WINDOW. An event of a paused endpoint that is older is deleted without being delivered. Events hold the webhook body, including the presented credentials of a presentation result, encrypted at rest.",
        )
        .meta({ group: "webhook", order: 50 }),
    WEBHOOK_DELIVERY_INTERVAL: Joi.number()
        .integer()
        .min(1)
        .default(5)
        .description(
            "How often, in seconds, each instance looks for webhook events whose next attempt is due. A new event is sent right away; this interval is for retries and for events another instance stored.",
        )
        .meta({ group: "webhook", order: 60 }),
});
