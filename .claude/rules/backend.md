---
paths:
  - "apps/backend/**/*.ts"
---

# Backend code

Before you change backend code, read `.github/instructions/backend-architecture.instructions.md` once per session and apply it. It owns the rules for dependency direction, forbidden imports in `application/` and `domain/`, ports, controllers, errors and composition. `apps/docs/docs/contributing/backend-architecture.md` says where new code goes and how to add an endpoint, a migration, an environment variable or an adapter.

The rules apply to new or explicitly migrated code. Do not refactor unrelated areas to match them.
