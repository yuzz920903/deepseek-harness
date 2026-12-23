---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-23-team-reports

English | [中文](2026-12-23-team-reports.zh.md)

## Summary

Adds the ordinary team/report Session event for typed role-team reports stored in the router Session log.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-12-23-team-reports
baseline: false
changes:
  - root: "event:team/report"
    previous: null
    after: "98c2cda89a8602ec04a1ae6b566ab778393ae719dd3e1947930c7aa614801b6a"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

Existing Session logs are unchanged and remain readable. Older readers that do not know team/report fail closed with an unsupported-event refusal before interpreting the log. Current readers ignore reports for other team ids and fold matching reports into the host-only teamReports projection; no existing event payload or discriminator changed.

<a id="verification"></a>
## Verification

pnpm exec vitest run packages/team/agent-team/tests packages/team/tool-agent-team/tests: 6 files, 169 tests passed. pnpm exec tsc -b packages/team/agent-team packages/team/tool-agent-team: passed.

<a id="dev-note"></a>
## Dev Note

None.
