---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-23-team-reports

[English](2026-12-23-team-reports.md) | 中文

## 概述

新增普通 Session 事件 team/report，用于在 router Session 日志中保存类型化的角色群报告。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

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
## 兼容性

已有 Session 日志保持不变且仍可读取。不认识 team/report 的旧读取方会在解释日志前以不支持事件拒绝并安全停止。当前读取方会忽略其他团队的报告，并把匹配报告折叠到 host-only 的 teamReports 投影；现有事件载荷与判别字段均未改变。

<a id="verification"></a>
## 验证

pnpm exec vitest run packages/team/agent-team/tests packages/team/tool-agent-team/tests：6 个文件、169 个测试通过。pnpm exec tsc -b packages/team/agent-team packages/team/tool-agent-team：通过。

<a id="dev-note"></a>
## 开发备注

无。
