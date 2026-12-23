import type { SessionStore } from "../../../../session/application/session-store.js";
import type {
    Notification,
    SessionData,
} from "../../../../session/domain/session-data.js";

export class CredentialNotificationNotFound extends Error {
    constructor(notificationId: string) {
        super(`No notifications found in session`);
        this.name = "CredentialNotificationNotFound";
        this.notificationId = notificationId;
    }

    readonly notificationId: string;
}

/**
 * The notification request is not one the endpoint understands: a required
 * parameter is missing or a value is not allowed (OID4VCI 1.0 Section 11.3,
 * `invalid_notification_request`).
 */
export class InvalidCredentialNotificationRequest extends Error {
    constructor(message: string) {
        super(message);
        this.name = "InvalidCredentialNotificationRequest";
    }
}

export class RecordCredentialNotification {
    constructor(
        private readonly sessions: Pick<SessionStore, "updateForTenant">,
    ) {}

    async execute(
        session: SessionData,
        notificationId: string,
        event: NonNullable<Notification["event"]>,
        eventDescription?: string,
    ): Promise<Notification> {
        const notification = session.notifications.find(
            (item) => item.id === notificationId,
        );
        if (!notification) {
            throw new CredentialNotificationNotFound(notificationId);
        }

        notification.event = event;
        // Wallets may notify several times; a description belongs to its event.
        notification.eventDescription = eventDescription;
        // The latest event is kept on its notification; only the session's
        // first event decides its status and outcome, see
        // HandleCredentialNotification.
        await this.sessions.updateForTenant(session.tenantId, session.id, {
            notifications: session.notifications,
        });
        return notification;
    }
}
