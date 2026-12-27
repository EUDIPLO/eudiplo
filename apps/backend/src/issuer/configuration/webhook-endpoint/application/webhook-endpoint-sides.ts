import type { ConfigurationSide } from "../../../../shared/domain/configuration-side.js";
import { ConflictError } from "../../../../shared/domain/conflict-error.js";
import type { WebhookEndpointRepository } from "../ports/webhook-endpoint.repository.js";
import type {
    SideRecordActor,
    WebhookEndpointSideLog,
} from "../ports/webhook-endpoint-side-log.js";

/**
 * How often a side is decided anew when the endpoint changed between the
 * read and the write. An endpoint has two sides at most, so more than one
 * retry needs the endpoint to be deleted and created again in between.
 */
const ATTEMPTS = 3;

/**
 * The endpoint was changed, or deleted and created again, each time a side
 * was about to be recorded on it. The request can be sent again.
 */
class WebhookEndpointChangedMeanwhile extends ConflictError {
    constructor(endpointId: string, side: ConfigurationSide) {
        super(
            `Webhook endpoint ${JSON.stringify(endpointId)} changed ${ATTEMPTS} times while the ${side} side was recorded on it`,
        );
        this.name = "WebhookEndpointChangedMeanwhile";
    }
}

/**
 * The endpoint is recorded for a side the caller does not manage, so the
 * caller may not record another side on it.
 */
export class WebhookEndpointKeptForOtherSide extends Error {
    constructor(
        readonly endpointId: string,
        /** The recorded side the caller does not manage. */
        readonly side: ConfigurationSide,
    ) {
        super(
            `Webhook endpoint ${JSON.stringify(endpointId)} is recorded for the ${side} side`,
        );
        this.name = "WebhookEndpointKeptForOtherSide";
    }
}

/** Who names an endpoint for a session of a side, or changes it. */
export interface SideClaimant {
    /** The sides the caller manages. */
    manages: readonly ConfigurationSide[];
    /** The caller, as the audit log names them. */
    actor: SideRecordActor;
    /** The `X-Request-Id` of the caller's request. */
    requestId?: string;
}

/**
 * Records on a webhook endpoint the sides it is kept for (`sides`), which
 * count for a change like the references `WebhookEndpointReferences`
 * finds. A side is recorded for the manage role that creates or changes
 * the endpoint alone, and for a credential offer that names it. So a side
 * can keep an endpoint for itself before anything names it, and a caller
 * that only creates offers cannot take an endpoint of the presentation
 * side by naming it.
 */
export class WebhookEndpointSides {
    constructor(
        private readonly endpoints: Pick<
            WebhookEndpointRepository,
            "findForTenant" | "addSide"
        >,
        private readonly log: WebhookEndpointSideLog,
    ) {}

    /**
     * Records `side` on the endpoint a caller names for a session of that
     * side, or changes as the manager of that side alone. An endpoint
     * without a recorded side is open to every caller, as it is to both
     * manage roles: the sides of a tenant often share one, and a side that
     * wants an endpoint for itself creates or changes it with its manage
     * role, which records it. One recorded for the other side alone
     * belongs to it: adding a side is a change of the endpoint, so it
     * needs the manage role of that side. An endpoint the tenant does not
     * have is left to the caller, as before.
     *
     * @throws WebhookEndpointKeptForOtherSide
     */
    async claim(
        tenantId: string,
        endpointId: string,
        side: ConfigurationSide,
        by: SideClaimant,
    ): Promise<void> {
        await this.record(tenantId, endpointId, side, by, (recorded) => {
            const unmanaged = recorded.find((one) => !by.manages.includes(one));
            if (unmanaged)
                throw new WebhookEndpointKeptForOtherSide(
                    endpointId,
                    unmanaged,
                );
            return true;
        });
    }

    /**
     * The same for a use without a caller, such as the renewal of a
     * refresh token that names the endpoint: an endpoint without a
     * recorded side is recorded for `side`.
     *
     * @param actor what the audit log names for the record
     * @returns `false` when the endpoint is recorded for the other side
     * alone, so that `side` must not send to it: it was created anew under
     * the ID by that side after the one `side` used was deleted. Also when
     * the endpoint kept changing while this was decided: nobody can send
     * the request again, and not sending is the safe answer.
     */
    async claimUnrecorded(
        tenantId: string,
        endpointId: string,
        side: ConfigurationSide,
        actor: SideRecordActor,
    ): Promise<boolean> {
        try {
            return await this.record(
                tenantId,
                endpointId,
                side,
                { actor },
                (recorded) => recorded.length === 0,
            );
        } catch (error) {
            if (error instanceof WebhookEndpointChangedMeanwhile) return false;
            throw error;
        }
    }

    /**
     * Records `side` unless it is recorded or the tenant has no such
     * endpoint. The side is added to the very sides `mayJoin` saw: when
     * the endpoint changed in between, for example deleted and created
     * anew by the other side, the decision is taken again.
     *
     * @param mayJoin whether `side` may be recorded next to the sides of
     * the other side that are recorded
     * @returns whether `side` may use the endpoint
     */
    private async record(
        tenantId: string,
        endpointId: string,
        side: ConfigurationSide,
        by: Pick<SideClaimant, "actor" | "requestId">,
        mayJoin: (recorded: ConfigurationSide[]) => boolean,
    ): Promise<boolean> {
        for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
            const endpoint = await this.endpoints.findForTenant(
                tenantId,
                endpointId,
            );
            const before = endpoint?.sides ?? [];
            if (!endpoint || before.includes(side)) return true;
            if (!mayJoin(before)) return false;
            const after = await this.endpoints.addSide(
                tenantId,
                endpointId,
                side,
                before,
            );
            if (after) {
                await this.log.sideRecorded({
                    tenantId,
                    endpointId,
                    before,
                    after,
                    actor: by.actor,
                    requestId: by.requestId,
                });
                return true;
            }
        }
        throw new WebhookEndpointChangedMeanwhile(endpointId, side);
    }
}
