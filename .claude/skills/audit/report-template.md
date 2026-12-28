# Audit report template

Fill in every `<…>` and keep the headings and their order. The report is everything inside the block.

```
# Audit: <area> at <commit> (<date>)

Reviewers: <list>. Findings: <n> reported, <n> confirmed, <n> unverifiable, <n> refuted, <n> known.

## Summary
<one line per confirmed or unverifiable new finding: severity, claim, file:line>

## Candidate issues
For each new confirmed finding, a ready-to-file issue:
### <title>
Labels: audit, <security|spec|docs|compat|quality|ux>
<body: claim, scenario, independent trace from the verifier, fix, reviewer and verifier verdicts>

## Known findings
<finding → issue link>

## Unverifiable
<finding → what would settle it>

## Reviewer reports
<each report verbatim under its own heading>

## Appendix: refuted
<finding → verifier reason>
```
