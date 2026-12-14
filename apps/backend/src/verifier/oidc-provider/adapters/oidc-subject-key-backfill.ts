import { Injectable, type OnApplicationBootstrap } from "@nestjs/common";
import { SubjectKeys } from "../application/subject-keys.js";

/**
 * Gives every client with a subject its own key before the server accepts
 * requests. Every replica may run it: a key is only written where none is
 * stored.
 */
@Injectable()
export class OidcSubjectKeyBackfill implements OnApplicationBootstrap {
    constructor(private readonly subjectKeys: SubjectKeys) {}

    async onApplicationBootstrap(): Promise<void> {
        await this.subjectKeys.backfill();
    }
}
