import { Injectable } from "@nestjs/common";
import { OnEvent } from "@nestjs/event-emitter";
import type { Counter } from "@opentelemetry/api";
import { MetricService } from "nestjs-otel";
import {
    EVENT_RECORDED,
    type RecordEventInput,
} from "../../../../event-register/ports/event-recorder.js";

/**
 * Counts issued credentials from the `credential.signed` events of the event
 * register, which every credential format records once per credential, also
 * for deferred issuance and batches. The event is emitted once it is stored:
 * a credential whose event could not be stored is not counted.
 */
@Injectable()
export class OtelCredentialMetrics {
    private readonly issued: Counter;

    constructor(metrics: MetricService) {
        this.issued = metrics.getCounter("eudiplo_credentials_issued", {
            description: "Credentials signed for a wallet",
        });
    }

    @OnEvent(EVENT_RECORDED)
    onRecorded(event: RecordEventInput): void {
        if (event.type !== "credential.signed" || event.outcome === "failure")
            return;
        this.issued.add(1, {
            tenant_id: event.tenantId,
            credential_configuration_id: label(
                event.details?.credentialConfigurationId,
            ),
            format: label(event.details?.format),
        });
    }
}

/** Event details are untyped; only text becomes a label. */
const label = (value: unknown): string =>
    typeof value === "string" ? value : "";
