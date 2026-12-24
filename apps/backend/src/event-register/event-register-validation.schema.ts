import Joi from "joi";

export const EVENT_REGISTER_VALIDATION_SCHEMA = Joi.object({
    EVENT_REGISTER_REFERENCE: Joi.boolean()
        .default(true)
        .description(
            "Record the `reference` of a session in its event register events. With `false`, new events have `reference: null`. The register is never pruned, so set it to `false` if your references can be linked to a person. Events already recorded do not change.",
        )
        .meta({ group: "event-register", order: 10 }),
});
