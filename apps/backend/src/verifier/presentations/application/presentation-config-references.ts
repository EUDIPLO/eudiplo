import { Injectable } from "@nestjs/common";
import {
    type ReferencingChange,
    referencesAfterChange,
} from "../../../shared/domain/configuration-reference.js";
import type {
    PresentationConfigReference,
    PresentationConfigReferenceKind,
} from "../domain/presentation-config-reference.js";
import type { PresentationConfigReferenceSource } from "../ports/presentation-config-reference-source.js";

/**
 * Collects the configurations that name a presentation config. The features
 * that own OpenID Connect clients, issuance and credential configurations and
 * issuance policies register a source, so this module does not depend on them.
 */
@Injectable()
export class PresentationConfigReferences {
    private readonly sources: PresentationConfigReferenceSource[] = [];

    register(source: PresentationConfigReferenceSource): void {
        this.sources.push(source);
    }

    async find(
        tenantId: string,
        presentationConfigId: string,
    ): Promise<PresentationConfigReference[]> {
        const found = await Promise.all(
            this.sources.map((source) =>
                source.findReferences(tenantId, presentationConfigId),
            ),
        );
        return found.flat();
    }

    /** The configurations that name it once `change` is applied. */
    async findAfter(
        tenantId: string,
        presentationConfigId: string,
        change: ReferencingChange<PresentationConfigReferenceKind>,
    ): Promise<PresentationConfigReference[]> {
        return referencesAfterChange(
            await this.find(tenantId, presentationConfigId),
            change,
            (kind, content) =>
                this.sources.some(
                    (source) =>
                        source.kind === kind &&
                        source.namesPresentationConfig(
                            content,
                            presentationConfigId,
                        ),
                ),
        );
    }
}
