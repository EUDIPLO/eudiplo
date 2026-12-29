export const TX_CODE_LOCKOUT_REPORTER = Symbol("TX_CODE_LOCKOUT_REPORTER");

/** Reports wrong transaction codes that used up the attempts of an offer. */
export interface TxCodeLockoutReporter {
    /**
     * A wrong `tx_code` used the last attempt of an offer. Never throws.
     * Approximate when requests for one offer run in parallel, see
     * `TxCodeAttempt.last`: more than one can count as the last.
     */
    locked(tenantId: string): void;
}

/** Reports nothing; the default of classes that tests construct directly. */
export const NO_TX_CODE_LOCKOUT_REPORTER: TxCodeLockoutReporter = {
    locked: () => undefined,
};
