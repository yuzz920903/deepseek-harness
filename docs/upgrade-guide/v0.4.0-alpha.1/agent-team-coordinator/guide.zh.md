---
kind: upgrade-guide
description: "Agent Team 主角色改用 coordinator 名称与标识；使用旧 router 词汇的自定义预设、SDK 导入和 team_report 调用方需要更新。"
---

# Agent Team 角色改用 coordinator 标识

[English](guide.md) | 中文

## 变更

随发行版交付的 Agent Team 主角色预设现为 `agent-team-coordinator`，显示名称为 `AT-coordinator`（原为 `agent-team-router` 与 `AT-router`）。`@deepseek-ai/dsh-agent-team` 用 `AGENT_TEAM_COORDINATOR_ROLE` 取代 `AGENT_TEAM_ROUTER_ROLE`，`TeamReportNeededFrom` 与 `team_report` 的 blocker 字段 `needed_from` 也改用 `coordinator`，不再使用 `router`。引用旧预设名或枚举值的自定义启动 patch、profile overlay、SDK 导入和提示词都需要迁移。已有的 `agent-team-router` 会话预设记录、`AT-router` 角色标识，以及包含 `router` 的历史 `team/report` 持久化记录仍可读取，并会以 coordinator 呈现。

## 迁移

1. 在自定义预设 patch 文件和 profile overlay 中，将 `agent-team-router` 替换为 `agent-team-coordinator`，并将显示名称从 `AT-router` 更新为 `AT-coordinator`。
2. 从 `@deepseek-ai/dsh-agent-team` 导入 `AGENT_TEAM_COORDINATOR_ROLE`，并将 `TeamReportNeededFrom` 的值改为 `coordinator`、`user` 或 `external`。
3. 更新自定义模型指令与 `team_report` 调用方：需要 coordinator 处理时传入 `needed_from: "coordinator"`，不再传入 `"router"`。
4. 不要改写 Session 日志或 `agent_team_roles` 存储：历史 `agent-team-router`、`AT-router` 与已持久化的 `router` 报告值都会按 coordinator 读取。
5. 对 SDK 使用者运行 `pnpm run typecheck`，重启 dsh，并确认预设菜单显示 `AT-coordinator`，内部 id 为 `agent-team-coordinator`。
