/**
 * The secret policy's grant rules, the fields that send their value out, and
 * why a field may not name a secret's source; shared with the CLI.
 */
export {
    isOutboundSecretField,
    SecretPolicy,
    secretSourceRefusal,
} from "@eudiplo/config-format/secret-policy.js";
