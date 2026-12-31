import type {
    PresentationConfigReference,
    PresentationConfigReferenceKind,
} from "../domain/presentation-config-reference.js";

/**
 * Finds the configurations of one kind that name a presentation config.
 * Implemented by the feature that owns the configuration, which registers it
 * with `PresentationConfigReferences`.
 */
export interface PresentationConfigReferenceSource {
    /** The kind of configuration this source reads. */
    readonly kind: PresentationConfigReferenceKind;

    /** Configurations of the tenant that name the presentation config. */
    findReferences(
        tenantId: string,
        presentationConfigId: string,
    ): Promise<PresentationConfigReference[]>;

    /**
     * True when a configuration of this kind, in its stored shape (the `spec`
     * of a configuration document), names the presentation config. Used for
     * configurations that are not stored yet, such as the documents of a
     * configuration import.
     */
    namesPresentationConfig(
        config: unknown,
        presentationConfigId: string,
    ): boolean;
}
