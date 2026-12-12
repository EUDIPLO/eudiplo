import {
    Column,
    CreateDateColumn,
    Entity,
    Index,
    ManyToOne,
    PrimaryGeneratedColumn,
} from "typeorm";
import { EncryptedJsonTransformer } from "../../../platform/data-encryption/encrypted-column.transformer.js";
import { Session } from "../../../session/entities/session.entity.js";
import type {
    AuthenticSourceToken,
    AuthorizationRequestSecrets,
} from "../domain/authentic-source-authorization.js";

/**
 * The person's authorization at an authentic source for one issuance
 * session: first the pending authorization request (state, browser binding,
 * PKCE verifier, nonce), then the DPoP-bound access token. Secrets are
 * encrypted at rest; the row is deleted with the session and when the
 * session's claims are removed.
 */
@Entity("authentic_source_authorization")
@Index(["tenantId", "stateHash"])
@Index(["tenantId", "sessionId", "sourceId"])
export class AuthenticSourceAuthorizationEntity {
    @PrimaryGeneratedColumn("uuid")
    id!: string;

    @Column("varchar")
    tenantId!: string;

    @Column("uuid")
    sessionId!: string;

    @ManyToOne(() => Session, { onDelete: "CASCADE" })
    session?: Session;

    @Column("varchar")
    sourceId!: string;

    /** `auth_session` of the interactive authorization. */
    @Column("varchar")
    authSession!: string;

    /** SHA-256 of the `state` sent to the authorization server. */
    @Column("varchar")
    stateHash!: string;

    /** SHA-256 of the secret in the browser's cookie. */
    @Column("varchar")
    browserHash!: string;

    /** `pending`, `used` (callback accepted) or `authorized`. */
    @Column("varchar")
    status!: string;

    @Column("text", { transformer: EncryptedJsonTransformer })
    request!: AuthorizationRequestSecrets;

    @Column("text", { nullable: true, transformer: EncryptedJsonTransformer })
    token?: AuthenticSourceToken | null;

    /** End of the pending request, then of the access token. */
    @Column()
    expiresAt!: Date;

    @CreateDateColumn()
    createdAt!: Date;
}
