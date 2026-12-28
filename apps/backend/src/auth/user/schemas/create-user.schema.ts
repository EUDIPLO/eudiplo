import { z } from "zod";
import { allRoles } from "../../roles/role.enum.js";

const RoleSchema = z.enum(
    allRoles as [(typeof allRoles)[number], ...(typeof allRoles)[number][]],
);

export const CreateUserSchema = z.strictObject({
    username: z.string().trim().min(1),
    email: z.string().trim().email().optional(),
    roles: z.array(RoleSchema),
    enabled: z.boolean().optional(),
});

export const UpdateUserSchema = CreateUserSchema.partial().extend({
    password: z
        .string()
        .min(8)
        .optional()
        .describe(
            "New permanent password for the user, at least 8 characters. Only with Keycloak, and only for an account that EUDIPLO created.",
        ),
});

export type CreateUser = z.infer<typeof CreateUserSchema>;
export type UpdateUser = z.infer<typeof UpdateUserSchema>;
