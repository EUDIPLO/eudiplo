import { Injectable } from "@nestjs/common";
import type { Counter } from "@opentelemetry/api";
import { MetricService } from "nestjs-otel";
import type { TxCodeLockoutReporter } from "../ports/tx-code-lockout-reporter.js";

/** Counts offers locked by wrong transaction codes. */
@Injectable()
export class OtelTxCodeLockoutReporter implements TxCodeLockoutReporter {
    private readonly lockouts: Counter;

    constructor(metrics: MetricService) {
        this.lockouts = metrics.getCounter("eudiplo_tx_code_lockouts", {
            description:
                "Wrong transaction codes that used the last attempt of a credential offer",
        });
    }

    locked(tenantId: string): void {
        this.lockouts.add(1, { tenant_id: tenantId });
    }
}
