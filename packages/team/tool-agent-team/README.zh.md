---
description: "为 Team 与角色会话提供任务板工具、类型化报告、角色群发现与消息以及指导。"
kind: "package-reference"
---

# @deepseek-ai/dsh-tool-agent-team

[English](README.md) | 中文

## 概述

此包让 subagent（子智能体）树中的每个 agent 创建、认领并完成共享任务，并让 coordinator 领导的 Agent Team 角色会话共享任务板、提交类型化报告、互相发现，并向其 coordinator 或下属发送消息。它添加四个任务 schema、类型化报告与角色群 schema 和两类指导。普通 subagent 控制工具负责子代理发现、通信、中断和收件箱等待。基础 bundle 加载服务与工具；新 Session 默认关闭 Team 模式。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

当根 Session 开启 Team 模式，或 Agent 属于具有共享任务板的 coordinator 领导角色群时，会向该 Agent 提供任务工具。`team_report` 只提供给已挂载的角色下属。提示词提供方在求值时读取同一状态。普通 subagent 控制工具始终可用。

模型需要共享任务板时，将此包与 `@deepseek-ai/dsh-agent-team` 一起挂载。子代理树的根和后代接收相同任务 schema 与任务策略；coordinator 领导的角色群接收相同任务 schema 与角色群策略。

### 何时选择

只要挂载了 Team 领域包且模型需要使用任务板，就选择本包；没有它时，只能通过 `ctx.agentTeams` 访问任务板。teammate 通过标准 `subagent`、`subagent_fork`、`send_message`、`list_agents` 与 `interrupt_agent` 工具创建和联系，因此组合还需要 `@deepseek-ai/dsh-tool-subagent` 与 `@deepseek-ai/dsh-tool-subagent-control`。

### 最小工作示例

本插件不接受配置；按照 [agent-team 配置](../agent-team/README.zh.md#smallest-working-setup)，把它挂载在 Team 领域包旁边：

```yaml
- id: tool-agent-team
  name: '@deepseek-ai/dsh-tool-agent-team'
```

设置 `interrupt`、`freshProvider` 或 `forkProvider` 的配置行不会激活，dsh 会在启动警告中指出该键。[升级指南](../../../docs/upgrade-guide/v0.2.1-rc.2/agent-team-subagents/guide.zh.md)把已移除的工具与键对应到替代方式，生成的[配置目录](../../../docs/config-catalog.zh.md#deepseek-aidsh-tool-agent-team)记录空配置。

让 Lead 启动子代理审查差异、创建审查任务并等待结果。`description` 说明子代理的工作；返回的名称用于寻址。

### 模型能做什么

任务工具补充普通 subagent 控制工具：

- **管理任务板**——`team_task_create`、`team_task_list`、`team_task_get` 与 `team_task_update` 为子代理树与 coordinator 拥有的角色群添加、浏览、读取与更新共享任务。
- **发现角色会话**——`team_list_role_sessions` 列出同一工作区内其他未归档的普通 AT 角色会话及其角色、名称、能力、已挂载的 coordinator、实时状态、可选上下文使用率与最新报告卡片。
- **报告类型化结果**——`team_report` 记录 progress、waiting、ready、blocked、failed 或 dropped，并携带验证、产物、可执行阻塞项、下一步与可重试性。
- **等待收件箱输入** — `wait_agent` 属于 `@deepseek-ai/dsh-tool-subagent-control`，无需此包即可使用。
- **创建和联系队友**——`subagent`、`subagent_fork`、`send_message`、`list_agents` 和 `interrupt_agent` 来自子代理工具包，本包不修改它们。

任务 `owner` 参数在子代理树中接受 `list_agents` 显示的名称（`lead`、完整名称（例如 `reviewer/checker`）或 Session id），在角色群中接受 `"coordinator"`、Session id 或唯一的直接角色名。任务结果以 `owner` 报告该名称；所有者没有名称时报告其 Session id；`unowned: true` 筛选没有所有者的任务，`unowned: false` 筛选已分配任务。`owner` 和 `unowned` 筛选不可同时使用。领域服务以 `ownerId` Session id 授权所有者，并在分配时将完整名称保存到 `ownerName`。根或 coordinator 可将任务重新分配给自身或合格成员；历史名册记录不授予权限。其他 agent 自行认领就绪任务。更新会检查归属和修订。

`write_scopes` 接受相对工作区根目录的文件或目录前缀，仅作提示，不接受绝对路径或 `..` 路径段。创建不修改工作区文件的任务时省略或传 `[]`；执行 `edit` 时省略会保留原范围，`[]` 会清空范围。

### 角色群发现与消息

每个普通 AT 角色会话都会收到 `team_list_role_sessions`。拥有 coordinator 或至少一个直接下属的角色会话还会收到 `team_send_message`：coordinator 传入直接下属的 `session_id`，或在当前只有一个直接下属具有该角色时传入 `role`；下属可以省略目标以联系其 coordinator。角色缺失或存在多个匹配时失败，绝不回退到其他角色。归档下属会将其从 coordinator 当前上下文中移除，因此下一次模型请求会看到缺失的角色。工具通过 Agent 注册表与预设注册表解析冷接收方，把已接受消息以 steer 送入其收件箱，只返回接受结果。下属在本轮完成时自动把最终助手答复回报给 coordinator。关联、发现、消息与任务板访问都限定在同一工作区内。

### 角色群任务板与类型化报告

coordinator Session 为其已挂载角色群拥有一个任务板。当调用方属于角色群时，四个 `team_task_*` 工具会分发到 `ctx.agentTeamRoles`；coordinator 是 Lead，已挂载的直接下属是合格受让者，只有 coordinator 可以改派。访问前会恢复冷 coordinator，角色群任务不要求 Team 模式。所有者接受 Session id、`"coordinator"` 或唯一的直接角色名。

已挂载下属还会收到 `team_report`。该工具在 coordinator Session 日志中保存类型化 `team/report` 事件并刷盘；`waiting`、`ready`、`blocked`、`failed` 与 `dropped` 会立即以紧凑结构化 `agent-message` JSON 送达 coordinator，`progress` 只更新目录条目，不唤醒 coordinator。阻塞报告必须携带阻塞项。`team_list_role_sessions` 返回带有实时状态、可选上下文使用率与最新报告的目录条目。

### 成功与失败的表现

任务工具返回紧凑的 JSON 任务视图或分页。过期修订、未授权操作、未就绪任务、不可用所有者与未确认的持久性返回错误。

角色工具返回紧凑 JSON；非角色调用方、缺失的关系、不可用的目标会话以及缺失或有歧义的角色都会返回错误（`TEAM_ROLE_UNAVAILABLE` 与 `TEAM_ROLE_AMBIGUOUS`）。报告持久化失败为 `TEAM_REPORT_PERSISTENCE_UNCONFIRMED`；持久写入后投递失败为 `TEAM_REPORT_DELIVERY_FAILED`。未挂载下属不能提交报告（`TEAM_ROLE_NO_LEADER`），coordinator 也不能向上报告（`TEAM_ROLE_NOT_SUBORDINATE`）。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

本节解释适配器背后的设计决策并指出实现它们的代码位置；可观察行为已在[使用本包](#use-this-package)中完整说明。

### 设计理念

适配器建立在五项承诺之上：

- **按 Session 选择工具。** 适配器为 Team 模式的根与后代，以及具有共享任务板的 coordinator 领导角色群添加共享任务工具；已挂载角色下属还会收到 `team_report`。领域服务在调用时解析权限。
- **树内单一工具族。** 对于 subagent 树，Team 不注册消息、列表或中断工具；标准 subagent 工具同样服务 Lead 与 teammate。角色会话使用独立的角色群工具。
- **声明式结果，紧凑 JSON。** 每个工具都声明完整结果 schema，并把该值渲染为紧凑 JSON，因此编译器会对照向模型承诺的结果检查 `execute`，任何结果都不会在缩进上消耗 token。
- **领域掌握裁决权。** 工具委托给 `ctx.agentTeams` 或 `ctx.agentTeamRoles`，后者强制执行 Lead 权限、CAS 修订与角色关系；适配器不添加更弱的路径。
- **角色通道保持作用域隔离。** 每个角色会话都能看到 `team_list_role_sessions`；`team_send_message` 只在存在在线 coordinator 关系时显示，`team_report` 只提供给已挂载下属，`agent-team:roles` 也只在存在该关系时加入关系条目，权限检查委托给 `ctx.agentTeamRoles`。

### 源码地图

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | 插件入口、已移除键拒绝、Team 与角色群策略，以及四个按 Agent 提供的任务工具 |
| [`src/role-tools.ts`](src/role-tools.ts) | 角色团队运行时上下文、发现、消息与类型化报告注册 |

### 策略与工具

一次插件注册提供动态的 `team:policy` 段落，以及 `ctx.tools` 所引入 `AgentToolRegistry` 中的四个任务工具。该段落和每个 Agent 的工具集合跟随根 Session 的 Team 模式，或角色群的任务板与报告通道。根不可用时禁用子代理树的 Team 工具与指导。树权限从 `ctx.subagents.rootOf(agent)` 派生；角色群权限与冷 coordinator 恢复来自 `ctx.agentTeamRoles`。任务负责人保留为 Session id。所有者参数在子代理树中通过 `ctx.subagents.resolveName()` 解析，在角色群中通过 `ctx.agentTeamRoles.resolveRoleTaskOwner()` 解析；两者都不授予权限。结果以 `owner: ownerName ?? ownerId` 取代保存的 `ownerId` 和 `ownerName` 字段。展示任务或编辑其内容无需读取后代目录。身份、发现、通信和等待属于 [subagent 控制工具](../../subagent/tool-subagent-control/README.zh.md)，切换 Team 模式时归属不变；开启 Team 模式只会去掉其中的结果汇报要求。subagent 运行时负责投递最终结果。每个普通角色会话都会从同一注册表收到 `team_list_role_sessions` 与 `agent-team:roles` 运行时上下文；存在在线关系时额外提供 `team_send_message`，已挂载下属额外获得 `team_report`，`ctx.agentTeamRoles` 负责关系授权、共享任务访问和报告持久化。

### 按作用域注册与拆除

插件在 Agent 创建、fork 或恢复时设置其任务工具；子级在 `subagent/start` 时加入其树时也会设置。除没有在线根的子级外，读取根的模式失败会使该 Agent 的创建失败。收到 `team/mode` Session 事件时以及 `agent/disposed` 之后，插件更新每个 Agent，因此根已消失的子级会失去这些工具；插件加载时也会更新已存在的 Agent。插件在收到 `agent-team/roles-changed`、`agent-preset/selected` 时以及 `ctx.agentTeamRoles` 可用时同步角色工具。策略文本在提示词组装时求值；角色群接收 `ROLE_TEAM_POLICY`，而非子代理树策略。策略已准入后，禁用 Team 模式会追加撤销通知；卸载此插件会在下一次被接受的组装中追加退出通知。步骤运行期间被撤下的任务工具会使该步骤中尚未开始的调用以 `UNKNOWN_TOOL` 失败，任务操作在适用时还会检查当前模式。插件释放时由各注册所属的 effect 移除全部注册。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

当包级约定不够用时阅读以下页面。它们从领域服务逐步进入 subagent 控制工具与精确 schema。

- [agent-team 包](../agent-team/README.zh.md)——这些工具背后的 `ctx.agentTeams` 与 `ctx.agentTeamRoles` 领域服务。
- [Agent Teams 子系统](../../../docs/subsystems/agent-team.zh.md)——持久 Team 类型与服务 API。
- [subagent 控制工具](../../subagent/tool-subagent-control/README.zh.md) — 通信、列表、中断和收件箱等待。
- [生成的工具目录](../../../docs/tool-catalog.zh.md#deepseek-aidsh-tool-agent-team)——模型接收的每个工具 schema。

-----

<a id="model-experience"></a>
## 模型体验

### Team 策略 system prompt

#### 模型看到什么

每个 Team 成员的 system prompt 都包含一个 `team:policy` 段落；Lead 与每个 teammate 看到相同的文本：

##### Team 策略

```markdown
Agent Teams is available in this session.

The Team Lead and all teammates share the same working directory and filesystem. Edits are immediately visible to every member. Split write work into disjoint scopes, record expected write scopes on shared tasks, and use task dependencies when work must be ordered. Write-scope overlap is advisory, not a lock.

Use the names returned by subagent, subagent_fork, or list_agents as owner when assigning or filtering shared tasks. The root can reassign tasks to itself or any continuable descendant; other agents claim ready tasks themselves. Shared-task workflow is list, get, claim with the current revision, perform the work, then complete. Task readiness never starts an owner. The root agent must wait for required teammates before giving the final answer.

Task changes do not end wait_agent calls, add inbox messages, or start idle agents. Use send_message when another agent needs to act on a task.
```

##### 角色群策略

```markdown
Agent Teams is available in this coordinator-led role team.

The coordinator and its attached role Sessions share the task board stored in the coordinator Session. The coordinator can reassign tasks; every member can create tasks, claim ready tasks, update its own work, and complete verified tasks. Use blocked_by for ordering and write_scopes for advisory file coordination; write scopes are not locks.

Use a session id, "coordinator", or a unique role name as task owner when assigning. Task readiness changes never start an Agent; use team_send_message when another member must act. Attached subordinates report progress and outcomes with team_report; waiting, ready, blocked, failed, and dropped reports reach the coordinator immediately.
```

#### Token 影响

适用策略是每个成员每次请求的固定成本。子代理树成员看到 `TEAM_POLICY`；角色群成员看到角色群变体。

#### KV Cache 影响

该文本对 Lead 与每个后代——或 coordinator 与其角色群——相同，并且在成员关系与插件保持不变期间不会变化，因此它保持稳定的 system prompt 前缀，包括父级与其 `subagent_fork` 子级之间。加载或卸载插件会改变每个成员的 system prompt，并使其已缓存前缀失效。

### 任务工具 schema

#### 模型看到什么

每个成员接收[生成工具目录](../../../docs/tool-catalog.zh.md#deepseek-aidsh-tool-agent-team)中的相同四个任务 schema。同一组 schema 同时服务子代理树与 coordinator 拥有的角色群任务板。结果是紧凑的 JSON 任务视图或分页。仅根可重新分配的限制在执行时实施，而非通过不同 schema 实施。

#### Token 影响

当任务板可用时，四个 schema 为每次请求的固定开销。工具结果增加紧凑 JSON；`team_task_list` 每页最多返回 100 个任务。所有者名称通常比其取代的 36 字符 Session id 更短。

#### KV Cache 影响

这些 schema 对 Lead 与每个后代（包括 `subagent_fork` 子级）都相同，也对角色群 coordinator 与其已挂载下属相同，因此相关成员共享同一任务工具前缀。工具结果追加在可复用前缀之后。加载或卸载插件会改变每个成员的工具列表，并使其已缓存前缀失效。

### 角色工具 schema

#### 模型看到什么

每个普通 AT 角色会话都会收到 `team_list_role_sessions`，它返回同一工作区内其他未归档普通角色会话的目录条目，包含角色、名称、能力、已挂载的 coordinator、实时 `running`/`idle`/`offline` 状态、可选上下文使用率与最新报告卡片。每个普通角色会话也会收到 `agent-team:roles` 运行时上下文；拥有 coordinator 或直接下属的角色会话还会收到 `team_send_message`，已挂载下属收到 `team_report`，coordinator 或已挂载下属还会收到共享的 `team_task_*` 工具。未挂载的角色会话只会看到目录工具和一条说明自身角色的上下文，不会看到角色关系、消息工具、任务板或报告工具。角色上下文只列出当前关联；`team_send_message` 面向 coordinator 时接受 `session_id` 或唯一 `role`，角色缺失或存在多个匹配时失败。所有角色与报告 schema 都出现在[生成的工具目录](../../../docs/tool-catalog.zh.md#deepseek-aidsh-tool-agent-team)中。

#### Token 影响

`team_list_role_sessions` 为每个角色会话增加固定 schema，只在调用时产生结果行。`team_send_message` 只在存在角色关系时增加一个 schema；`team_report` 为已挂载下属增加一个 schema，并只返回紧凑的 report id 与 state。角色上下文随当前直接成员增长，并在挂载、解除或归档后变化；已投递的报告消息只把结构化 JSON 加入 coordinator。

#### KV Cache 影响

角色会话在创建或关系变化时接收角色工具 schema；coordinator 或已挂载下属接收四个任务 schema，且只有已挂载下属接收 `team_report`。关系或归档变化会改变该会话的工具列表与下一次运行时上下文快照，不影响无关会话。实时状态与最新报告卡片只存在于目录结果，不进入缓存提示词前缀。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

这些限制说明策略与工具无法为一支团队保证什么。它们是当前包约束，不是与其他协作方式的对比。

- **提示词策略只负责协调，不负责 confinement**——它无法阻止 Bash 或外部进程写入重叠文件。
- **任务权限需要在线或可恢复的根** — 工具可用不保证操作执行时调用者的根或角色群 coordinator 仍可用。
- **无 Web 控件** — 浏览器任务板展示不属于此运行时包。
- **通用 Web 工具行** — `team_list_role_sessions`、`team_send_message` 与 `team_report` 不注册按键 Web 卡片，内置客户端通过通用行显示其原始参数与结果。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
