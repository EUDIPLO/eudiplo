/**
 * A pre-authorized offer for a configuration whose issuance policy requires a
 * presentation: only interactive authorization records the presentation, so
 * the wallet could never get the credential.
 */
export class PresentationRequiredByPolicy extends Error {
    constructor(
        readonly credentialConfigurationId: string,
        readonly policyId: string,
    ) {
        super(
            `Credential configuration '${credentialConfigurationId}' is issued under issuance policy '${policyId}', which requires a presentation in interactive authorization; a pre_authorized_code offer cannot meet it. Use the authorization_code flow.`,
        );
        this.name = "PresentationRequiredByPolicy";
    }
}

export class InvalidCredentialOffer extends Error {
    constructor() {
        super("Invalid credential configuration ID");
        this.name = "InvalidCredentialOffer";
    }
}

/**
 * The offer's credential lifetime for a configuration is longer than the
 * configuration allows: an offer may only shorten it.
 */
export class CredentialLifetimeTooLong extends Error {
    constructor(
        readonly credentialConfigurationId: string,
        readonly requestedSeconds: number,
        readonly longestSeconds: number,
    ) {
        super(
            `credentialLifetimeSeconds.${credentialConfigurationId} is ${requestedSeconds} seconds, longer than the ${longestSeconds} seconds credential configuration '${credentialConfigurationId}' allows (its lifeTime, the one-year mDOC default without lifeTime, or its issuance policy's maxCredentialLifetimeSeconds). An offer can only shorten the credential lifetime.`,
        );
        this.name = "CredentialLifetimeTooLong";
    }
}
