import { ConflictError } from "../../../../shared/domain/conflict-error.js";
import { NotFoundError } from "../../../../shared/domain/not-found-error.js";

export class IssuancePolicyNotFound extends NotFoundError {
    constructor(readonly id: string) {
        super(`Issuance policy '${id}' not found`);
        this.name = "IssuancePolicyNotFound";
    }
}

export class IssuancePolicyVersionNotFound extends NotFoundError {
    constructor(
        readonly id: string,
        readonly version: number,
    ) {
        super(`Issuance policy '${id}' has no version ${version}`);
        this.name = "IssuancePolicyVersionNotFound";
    }
}

/** A concurrent change of the policy stored the same version first. */
export class IssuancePolicyVersionTaken extends ConflictError {
    constructor(
        readonly id: string,
        readonly version: number,
    ) {
        super(
            `Issuance policy '${id}' was changed concurrently (version ${version} exists). Read it again and repeat the change.`,
        );
        this.name = "IssuancePolicyVersionTaken";
    }
}

/** Credential configurations still reference the policy. */
export class IssuancePolicyInUse extends ConflictError {
    constructor(
        readonly id: string,
        readonly credentialConfigIds: string[],
    ) {
        const noun =
            credentialConfigIds.length > 1
                ? "credential configurations"
                : "credential configuration";
        const names = credentialConfigIds
            .map((configId) => JSON.stringify(configId))
            .join(", ");
        super(
            `Issuance policy '${id}' is still referenced by ${noun} ${names}. Remove their policyId before deleting it.`,
        );
        this.name = "IssuancePolicyInUse";
    }
}
