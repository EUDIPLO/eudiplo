# Governance of this repository

EUDIPLO is governed by its [technical charter](https://github.com/EUDIPLO/.github/blob/main/CHARTER.pdf), summarized in the [organization's GOVERNANCE.md](https://github.com/EUDIPLO/.github/blob/main/GOVERNANCE.md). If this page and the charter differ, the charter applies.

The charter lets the Technical Steering Committee (TSC) define roles as long as they are documented in the MAINTAINERS file (sections 2.c and 2.e). This page defines the roles of the `EUDIPLO/eudiplo` repository and how people move between them. [MAINTAINERS.md](MAINTAINERS.md) lists who holds which role and refers to this page.

## Roles

| Role | GitHub permission | What the role does |
| --- | --- | --- |
| Contributor | none | Opens issues, pull requests, reviews and discussions. Takes issues with `/assign` (see [CONTRIBUTING.MD](CONTRIBUTING.MD)). |
| Triager | Triage | Labels, assigns, closes and reopens issues and pull requests, marks duplicates and curates `good first issue`s. |
| Committer | Write | Reviews and merges pull requests in the areas they own in [CODEOWNERS](CODEOWNERS), and mentors contributors in those areas. |
| Maintainer | Maintain, plus access to security advisories | Sets the technical direction, owns releases and repository settings, handles security reports, and is a voting member of the TSC. |

Each role includes the rights of the roles above it. Only Maintainers are voting members of the TSC; Triagers and Committers are not.

Security reports ([SECURITY.md](SECURITY.md)) are handled by Maintainers only. Other roles see a private advisory only when a Maintainer adds them to it.

## Becoming a Triager or Committer

These are the usual signals. They are guidance, not a checklist:

- **Triager:** regular, helpful activity over a few weeks, such as good issue reports, answers to other users, reproduced bugs or reviewed pull requests.
- **Committer:** several merged, non-trivial pull requests in one area, reviews that catch real problems, and familiarity with the contribution rules (DCO, Conventional Commits, upgrade notes, the [pull request checklist](CONTRIBUTING.MD#pull-requests)).

Process:

1. A Maintainer or Committer opens a pull request that adds the person to [MAINTAINERS.md](MAINTAINERS.md), and for a Committer also to [CODEOWNERS](CODEOWNERS) for their area. The description says why, with links to contributions.
2. The nominee confirms in the pull request that they accept.
3. The pull request stays open for at least 7 days for comments.
4. It is merged when a Maintainer other than the nominator approves and no Maintainer objects. If the nominator is the only active Maintainer, their approval is enough after the 7 days.
5. A Maintainer then grants the GitHub permission through the [EUDIPLO governance repository](https://github.com/EUDIPLO/governance), where teams and permissions are managed.

## Becoming a Maintainer

The charter's rule applies (section 2.c.iii): a Contributor becomes a Maintainer by majority approval of the existing Maintainers. Here this means a pull request to [MAINTAINERS.md](MAINTAINERS.md), as above, that is approved by a majority of all active Maintainers. Candidates are usually Committers who have owned an area over several months.

## Inactivity and stepping down

- Anyone can step down at any time by opening a pull request to [MAINTAINERS.md](MAINTAINERS.md).
- A Triager, Committer or Maintainer with no activity in this repository (commits, reviews, issue or pull request comments) for 6 months is asked whether they want to stay. Without an answer within 4 weeks, a Maintainer opens a pull request that moves them to the emeritus list.
- Emeritus members keep their credit in [MAINTAINERS.md](MAINTAINERS.md) and lose their GitHub permission. They can return to their former role with one Maintainer's approval.

## Removal

A Triager or Committer can be removed for breaching the [Code of Conduct](CODE_OF_CONDUCT.md), or for repeatedly merging changes that break the documented contribution rules after being asked to stop. Removal follows the same pull request process as a nomination; the person is told before the pull request is opened. Code of Conduct cases that involve private information are handled privately first.

A Maintainer is removed by majority approval of the other Maintainers (charter section 2.c.iii).

## Reviews and merging

- A pull request needs approval from someone other than its author: a Maintainer, or a Committer who owns the touched area in [CODEOWNERS](CODEOWNERS).
- While the repository has only one active Maintainer and no Committer for the touched area, that Maintainer may merge their own pull requests once CI passes.
- Dependabot's minor and patch updates of types, linters and test tools (group `npm-dev`) are approved and merged automatically once CI passes (`.github/workflows/dependabot-auto-merge.yml`). Every other Dependabot update, including security updates, needs a Maintainer's review.
- Only Maintainers start releases (the `Versioned Release` workflow, see [releases](apps/docs/docs/contributing/releases.md)).
- Required CI checks, the DCO check and the merge queue apply to everyone.

## Changing this page

Changes to the roles or processes on this page are TSC decisions under charter section 3: by majority of all voting members in a pull request, or by majority of those present at a public TSC meeting with quorum.

## Nomination template

Use this as the description of a nomination pull request:

```markdown
## Nomination

- **Person:** @github-handle
- **Role:** Triager | Committer (area: …) | Maintainer
- **Nominated by:** @github-handle

### Why

Two to five sentences on the person's work, with links to issues, pull requests and reviews.

### Acceptance

@github-handle, please confirm in a comment that you accept.
```
