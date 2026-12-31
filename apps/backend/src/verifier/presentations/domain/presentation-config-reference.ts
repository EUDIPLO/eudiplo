import {
    type ConfigurationKindNames,
    type ConfigurationReference,
    describeConfigurationReferences,
} from "../../../shared/domain/configuration-reference.js";

/** Kinds of configuration that can name a presentation config. */
export const PRESENTATION_CONFIG_REFERENCE_KINDS = [
    "OidcClient",
    "IssuanceConfig",
    "CredentialConfig",
    "IssuancePolicy",
] as const;

export type PresentationConfigReferenceKind =
    (typeof PRESENTATION_CONFIG_REFERENCE_KINDS)[number];

export function isPresentationConfigReferenceKind(
    kind: string,
): kind is PresentationConfigReferenceKind {
    return (PRESENTATION_CONFIG_REFERENCE_KINDS as readonly string[]).includes(
        kind,
    );
}

/** A configuration of the presentation config's tenant that names it. */
export type PresentationConfigReference =
    ConfigurationReference<PresentationConfigReferenceKind>;

/**
 * The ID a reference to the configuration carries: none for the issuance
 * configuration, which a tenant has once.
 */
export function presentationConfigReferenceId(
    kind: PresentationConfigReferenceKind,
    id: string,
): string | undefined {
    return kind === "IssuanceConfig" ? undefined : id;
}

const kindNames: ConfigurationKindNames<PresentationConfigReferenceKind> = {
    OidcClient: {
        singular: "OpenID Connect client",
        plural: "OpenID Connect clients",
        byDescription: true,
    },
    IssuanceConfig: "the issuance configuration (authorization servers)",
    CredentialConfig: {
        singular: "credential config",
        plural: "credential configs",
    },
    IssuancePolicy: {
        singular: "issuance policy",
        plural: "issuance policies",
    },
};

/** Roles that read a kind of configuration, named for hidden references. */
export type PresentationConfigReferenceReadRoles = (
    kind: PresentationConfigReferenceKind,
) => readonly string[];

/**
 * Names the configurations, such as `1 OpenID Connect client ("Shop") and 1
 * credential config ("membership")`; kinds whose references carry no ID are
 * only counted, with the roles that show them.
 */
export function describePresentationConfigReferences(
    references: PresentationConfigReference[],
    readRoles?: PresentationConfigReferenceReadRoles,
): string {
    return describeConfigurationReferences(references, kindNames, readRoles);
}

/** Message that names the configurations that use the presentation config. */
export function presentationConfigInUseMessage(
    presentationConfigId: string,
    references: PresentationConfigReference[],
    readRoles?: PresentationConfigReferenceReadRoles,
): string {
    return `Presentation config ${JSON.stringify(presentationConfigId)} is still used by ${describePresentationConfigReferences(references, readRoles)}. Remove these references before deleting the presentation config.`;
}

/** Thrown when a presentation config that configurations name is deleted. */
export class PresentationConfigInUseError extends Error {
    constructor(
        readonly presentationConfigId: string,
        readonly references: PresentationConfigReference[],
    ) {
        super(presentationConfigInUseMessage(presentationConfigId, references));
        this.name = "PresentationConfigInUseError";
    }
}
