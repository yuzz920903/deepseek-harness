---
description: "team 包组：子代理树的共享任务，以及由 coordinator 领导的角色群。"
kind: "package-group"
---

# team/ — 智能体团队协调

[English](README.md) | 中文

## 概要

Team 包让同一子代理树中的智能体共享任务归属和依赖，并让 coordinator 会话在同一工作区内协调手动创建的角色会话。服务保存每个根 Session 的 Team 选择和任务板，以及持久化的 coordinator 与下属角色关联。工具插件向模型提供任务操作、角色群发现与消息以及关系上下文。子代理创建、发现、消息和中断仍由 subagent 包族负责。

## 目录

- [包列表](#packages)
- [相关文档](#related-documentation)
- [开发者笔记](#dev-note)

-----

<a id="packages"></a>
## 包列表

| 包 | 职责 | ctx 键 |
|---|---|---|
| [`agent-team/`](agent-team/README.zh.md) | 子代理树共享任务板、Team 模式与 coordinator 领导的角色关联 | `ctx.agentTeams`、`ctx.agentTeamRoles` |
| [`tool-agent-team/`](tool-agent-team/README.zh.md) | 向符合条件的 Agent 提供任务工具与角色群发现和消息 | 注册到 `ctx.tools` |

<a id="related-documentation"></a>
## 相关文档

- [Agent Teams 子系统](../../docs/subsystems/agent-team.zh.md) — 任务与角色群类型、事件与服务 API。
- [Subagent 包](../subagent/README.zh.md) — 委派、发现与通信。

<a id="dev-note"></a>
## 开发者笔记

无。
