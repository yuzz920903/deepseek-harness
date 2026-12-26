---
description: "通过持久化共享任务板、coordinator 领导的角色群与类型化报告协调 Agent Team 成员。"
kind: "package-reference"
---

# @deepseek-ai/dsh-agent-team

[English](README.md) | 中文

## 概述

`dsh-agent-team` 为现有 subagent（子智能体）树添加持久化共享任务板，保存手动创建的角色会话之间的 coordinator 与下属关联，并记录类型化的角色群报告。subagent 成员使用标准 subagent 工具；角色会话共享 coordinator Session 的任务板、互相发现、提交结构化进度与结果，并通过 Team 工具向 coordinator 或直接下属发送消息。Team 提供比较并交换的任务归属更新。挂载 `dsh-tool-agent-team` 可提供这些工具。子代理树成员共享同一检出目录。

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

新 Session（包括普通分叉）默认关闭 Team 模式。参见[会话模式升级指南](../../../docs/upgrade-guide/v0.2.1-rc.2/session-team-mode/guide.zh.md)。在根 Session 的模型与推理等级菜单中打开**使用智能体团队**。关闭开关后，整棵树的后续步骤不再显示 Team 工具和提示词，同时保留任务与子代理。选择重启后仍有效；没有保存选择的历史任务板保持开启。

设置 `defaultEnabled: true` 可在首次模型步骤之前启用新根 Session，包括普通分叉。初始化将选择保存为 `team/mode`；保存失败会拒绝 Agent 创建。已有选择优先，恢复 Session 时始终不应用默认值，包括从未保存选择的会话。后代使用其存活根节点的模式。[SDK 配置指南](../../../docs/user/guide/python-sdk.zh.md#enable-team-mode)提供可直接使用的 patch；标准 bundle 保持此选项关闭。

模式切换无需等待排队中的任务修改即可生效。每项修改在开始时检查当前模式：已经进入执行的操作继续完成，仍在排队的操作若开始时 Team 仍关闭则被拒绝。重新开启允许后续操作继续。保存失败时，已经追加的选择仍然有效；重试同一选择会再次保存，不重复记录模式。

当 subagent 需要持久化共享任务归属和依赖关系时，添加此包。与 `@deepseek-ai/dsh-tool-agent-team` 一起挂载可提供模型工具。

### 何时选择

委派 agent 需要划分和跟踪共享工作时选择此包。无需共享任务板时，普通 subagent 已足够。Team 不创建隔离工作目录、不跨进程协调，也不自动释放任务所有者。

### 最小工作配置

<a id="smallest-working-setup"></a>

在已经提供 continuable subagent、其消息工具和持久会话存储的组合（例如基于 `@deepseek-ai/dsh-base` 的 profile）中挂载两个 Team 包：

```yaml
# smallest Team addition over a composition with continuable subagents
- name: '@deepseek-ai/dsh-agent-team'
- name: '@deepseek-ai/dsh-tool-agent-team'
```

例如，让模型启动子代理审查差异，并在任务板上跟踪工作。配置字段均为可选项，在启动时校验：

| 字段 | 默认值 | 含义 |
|---|---|---|
| `maxTasks` | `256` | 任务板上最多的未删除任务数 |
| `defaultEnabled` | `false` | 为没有已有选择的新根会话保存 Team 模式开启状态 |

生成的[配置目录](../../../docs/config-catalog.zh.md#deepseek-aidsh-agent-team)是每个受支持字段及其 JSDoc 的穷尽式真源。设置 `maxMembers`、`maxMessageBytes` 或 `disposalTimeoutMs` 的配置行不会激活，dsh 会在启动警告中指出该键；[升级指南](../../../docs/upgrade-guide/v0.2.1-rc.2/agent-team-subagents/guide.zh.md)列出替代方式。

### Teammate

让 Lead 使用工作 `description` 启动子代理：`subagent` 从全新上下文开始，`subagent_fork` 继承已完成轮次。返回的名称（例如 `reviewer`）用于寻址队友；传入 `name` 可选择名称。名称在同一创建者的子级之间唯一，描述可以重复。

每个根 agent 及其后代组成一个 Team。任务可分配给根 agent 或 subagent 运行时发现的任意深度的可继续执行后代。历史名册记录仍可读取，但不授予分配权限。

### teammate 之间的消息

成员通过标准 `list_agents` 发现整棵树，并通过 `send_message` 按名称联系另一成员。subagent 运行时负责路由、发送方归属和冷恢复。

### 共享任务板

任何成员都可以添加任务，包含标题、详情、对其他任务的可选依赖，以及可选的文件触及提示。只有 pending 且全部依赖完成的任务才可 claim。认领被拒绝时，`TEAM_TASK_BLOCKED` 会指出当前非 pending 状态或依赖未完成；仍先检查所有权。

成员可认领任务开始工作、完成任务、释放任务或重新打开任务。根 agent 可将任务重新分配给自身或任意可达的可继续执行后代。其他成员自行认领任务。所有变更均采用比较并交换，过期更新无法覆盖较新的工作。

pending 和 in-progress 任务会提示与其他 in-progress 任务的写入范围重叠。completed 和 deleted 任务不再返回重叠警告。警告不会阻止操作。已删除任务保留在历史中，但从活动列表中消失。

### 角色会话与 coordinator

使用随发行版交付的 AT 预设创建的会话加入角色群：`AT-coordinator`（`agent-team-coordinator`）是主 Agent，`AT-developer`（`agent-team-developer`）与 `AT-tester`（`agent-team-tester`）是子 Agent；预设 id 使用 `AT-*` 前缀时也会被识别。已有的 `agent-team-router` 预设记录和 `AT-router` 角色标识仍会识别为 coordinator。coordinator 可以拥有其他 AT 角色预设的直接下属；每个下属最多有一个 coordinator，coordinator 本身不能作为下属挂载或再嵌套。关联、选择、发现、消息与任务板访问都限定在同一工作区内。新建空白 AT 会话会先通过 [Web 角色选择器](../../client/ui-agent-team/README.zh.md)建立关联再发送首条消息；[会话菜单](../../client/ui-agent-team/README.zh.md)或 `ctx.agentTeamRoles.assignSubordinate` 创建或更换关联，`unassignSubordinate` 解除关联。`listAssignments` 返回活动关联。

关联保存在 `agent_team_roles` 存储域中，因此重启后仍然存在，且不需要改写任一 Session 日志。归档会话会移除其关联：已归档的下属从 coordinator 当前上下文中消失，已归档的 coordinator 会让原下属失去 leader，取消归档也不会恢复关联。每个普通 AT 角色会话都可以通过 `team_list_role_sessions` 列出同一工作区内的其他角色会话；coordinator 的运行时上下文列出每个当前直接下属的 Session id、角色、名称与创建关联时记录的能力描述，下属的运行时上下文显示其 coordinator。所需角色缺失时，coordinator 会报告缺失角色，而不是自行代做；`team_send_message` 指向缺失角色时失败。[工具包](../tool-agent-team/README.zh.md)负责面向模型的工具与上下文文案。

### 角色群任务板与类型化报告

coordinator Session 通过子代理树同样使用的 `team/task` 事件与 `agentTeam` 投影，拥有本角色群的共享任务板。coordinator 是 Lead，已挂载的直接下属是可指派成员。成员使用四个 `team_task_*` 工具创建、列出、读取和更新任务；只有 coordinator 可以改派。所有者参数接受 Session id、`"coordinator"` 或唯一的直接角色名。访问任务板前会恢复冷 coordinator，且角色群任务不要求已保存的 `team/mode` 选择。

已挂载下属使用 `team_report` 记录类型化进度与结果。每份报告都作为 `team/report` 事件保存在 coordinator Session 日志中，host-only 的 `teamReports` 投影保留每个上报 Agent 的最新报告。`waiting`、`ready`、`blocked`、`failed` 和 `dropped` 会立即以紧凑的结构化 `agent-message` 通知 coordinator；`progress` 只更新目录条目，不唤醒 coordinator。阻塞报告必须说明阻塞项、可解除方，以及可选的最小动作。已立即投递的状态会抑制该轮重复的自由文本消息。

`team_list_role_sessions` 返回目录条目，组合角色身份与能力、实时 `running`/`idle`/`offline` 状态、来自 token-meter 数据的可选 `contextUsedRatio`，以及最新报告卡片。完整报告历史保留在 coordinator Session 的只追加日志中。在没有独立评估器前，本包不会推导绩效评分。

### 等待与中断

标准 `wait_agent` 工具等待当前调用者的下一步收件箱，无需 Team 模式即可使用；参见 [subagent 控制工具](../../subagent/tool-subagent-control/README.zh.md#wait_agent)。任务变化和 Team 模式切换不会结束等待、添加收件箱输入或启动空闲 Agent。需要 Agent 处理更新时使用 `send_message`。

当 [subagent 控制插件](../../subagent/tool-subagent-control/README.zh.md#use-this-package)启用 `config.interrupt` 时，祖先可通过 `interrupt_agent` 停止后代的当前轮次。内置配置默认关闭此工具。中断保留尚未认领的排队消息，也不改变任务归属。

### 成功与失败的表现

成功时返回已提交的任务修订。未知所有者、未就绪任务、过期修订、未授权修改和任务数量耗尽会报告类型化错误。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

本节解释服务背后的设计决策并指出实现它们的代码位置；可观察行为已在[使用本包](#use-this-package)中完整说明。

### 设计理念

本服务建立在五项承诺之上：

- **一棵树、一套身份。** subagent 运行时解析根并发现后代；Team 不维护第二套成员权限来源。
- **持久日志、派生状态。** Lead 日志拥有任务和子级目录事实；每个目标 Agent 拥有已接受的消息。
- **显式权限。** 每个服务方法都接收确切的 live 调用方 `Agent`；任务 owner 或 Lead 可以变更任务，只有 Lead 可以 reassign。
- **超出上限时明确失败。** `maxTasks` 是经过校验的部署值，耗尽时报告类型化错误，而不是复用 id。
- **角色协调复用 Team 存储。** coordinator 关联仍使用独立域；角色任务与报告复用现有任务事件、`agentTeam` 投影和 Session 日志。

任务提交与 Agent 输入等待保持分离；[`wait_agent`](../../subagent/tool-subagent-control/README.zh.md#wait_agent) 仅等待调用者的收件箱。

### 源码地图

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | 插件入口、配置校验和任务服务注册 |
| [`src/role-team.ts`](src/role-team.ts) | 持久角色关联、角色群目录、角色任务板、类型化报告、普通会话消息与自动兜底回报 |
| [`src/role.ts`](src/role.ts) | 浏览器安全的 AT 预设分类与主/子 Agent 位置辅助函数 |
| [`src/task-board.ts`](src/task-board.ts) | 子代理树与角色群任务板共用的 CAS 命令、DAG 校验与派生视图 |
| [`src/journal.ts`](src/journal.ts) | 串行化的 Lead 日志事务与提交通知 |
| [`src/projection.ts`](src/projection.ts) | 回放保存的模式与任务记录，发布 `agentTeam` 客户端视图 |
| [`src/report-projection.ts`](src/report-projection.ts) | 类型化报告的 host-only 回放，保留每个上报 Agent 的最新报告 |
| [`src/task-view.ts`](src/task-view.ts) | 任务板与客户端视图共用的纯任务就绪性和写入重叠推导 |

### Team 身份与成员关系

subagent 服务通过 `subagents.rootOf()` 解析当前在线调用者的根。中间创建者可以离线。普通 Session fork 会成为一棵新树的根。Team 使用该根 Session 作为任务板所有者，不另设成员对象。

### 任务受让者

重新分配通过与 `list_agents` 相同的发现机制解析根或可继续执行后代。历史 `team/member` 记录保留在 Session 日志中，不能授权分配。coordinator 领导的角色群通过当前已挂载的直接下属解析改派目标；coordinator 可以指派给自己、下属 Session id 或唯一的直接角色名。

### 消息与历史 mailbox

成员通信、Steer 投递、冷恢复和发送方包装属于 subagent 运行时。历史 `team/message/queued`、`team/message/delivered` 记录和 `team-message` 来源仍可解码，但绝不再投递或确认。

### 共享任务板

任务是完整的版本化快照。修改必须携带 `expectedRevision`；过期更新报告 `TEAM_TASK_STALE_REVISION`。数字形式的 `task-<n>` id 保持在安全整数范围内。删除的任务保留为重放墓碑，但不占用 `maxTasks`，也不出现在 `listTasks()` 中。规范化的工作区相对 `writeScopes` 会警告进行中工作的重叠，而不阻止认领或授权写入。相同的快照、修订、依赖和写入范围规则适用于保存在 coordinator Session 日志中的角色群任务板；它不要求 Team 模式。

### 持久性模型

Team 在激活前要求 `sessionPersistence` 可用。`Service.init` 等待 `agentTeam` 投影注册完成后才发布服务就绪状态。日志持有返回的 handle，通过 `stateOf(session)` 读取任务状态；调用者使用 Team 服务，不另行注册 reader。

任务修改在向当前在线根 Session 追加 `team/task` 前响应取消，随后等待刷盘完成。取消不能撤回已追加的记录。刷盘失败或没有监听器参与时，以 `TEAM_TASK_PERSISTENCE_UNCONFIRMED` 报告任务 id 和修订号：任务已可见，但持久性未知。重试前先读取该任务。任务记录仅保留在日志中。不重写已提交任务或历史载荷代次。

角色群报告在投递前向 coordinator Session 追加一条 `team/report` 事件并刷盘。刷盘失败或没有监听器参与时抛出 `TEAM_REPORT_PERSISTENCE_UNCONFIRMED`；报告已可见，重试前应检查最新报告。投递使用现有 `agent-message` 中继，绝不重写报告事件。Session 只追加日志、同步 `session/event` 与 `sessionProjections` 驱动共同构成事件流；任务与报告状态都是其投影，而不是独立存储。

投影忽略历史名册与邮箱记录，不校验或保留其载荷。投影仅保存任务板、模式选择和恢复元数据。缺少 `ownerName` 的第 7 版检查点仍可复用；后缀回放从后续任务事件记录名称，不回填历史任务。不兼容的投影检查点从未改写的 Session 日志重建；参见[升级指南](../../../docs/upgrade-guide/v0.2.1-rc.3/team-projection/guide.zh.md)。

### Dispose

卸载服务会注销投影。保留的 handle 仍可读取，并在已获准工作收尾期间按需折叠 Session 事件。Team 不拥有 Agent：队友仍由 subagent 运行时管理，容量、收尾和拆除均由后者负责。

### 浏览器投影

`agentTeam` 投影发布未删除任务视图，并在最后有效状态旁报告失败。历史名册与邮箱记录不会导致任务板投影失败。投影失败后，任务读取和修改均以 `TeamError` `TEAM_STATE_CORRUPT` 报错，不再追加任务事件。模式选择仍可保存并生效，包括关闭 Team；投影错误持续可见。无效模式载荷保留最后有效选择，并发布投影错误。角色群任务通过 coordinator Session 的 `agentTeam` 投影发布；`teamReports` 为 host-only，不发送给浏览器。[子系统参考](../../../docs/subsystems/agent-team.zh.md#web-projection)定义线上的类型。

[Web UI](../../client/ui-agent-team/README.zh.md)展示任务、打开新建会话关联选择器，并在会话菜单中提供将角色会话关联到 coordinator 或解除关联的对话框。普通 subagent 导航负责成员列表；任务所有者标签显示所有者的完整名称，所有者没有名称时显示其 Session id。

### 角色关联与投递

`AgentTeamRoleService` 打开 `agent_team_roles` 域，并按下属 Session id 索引关联。只有当前预设解析为 `agent-team-` 或 `AT-` 的普通会话才能参与；coordinator 校验、自关联和拒绝 coordinator 作为下属都在持久化写入前完成。组合了可选 Workspace 注册表时，服务会隐藏位于不同工作区或已归档会话的关联，在 `workspace/session-archived` 后从存储中移除已归档关联，并在异步恢复后、投递前重新检查工作区归属。写入完成后发出 `agent-team/roles-changed`，观察者失败只记录日志，不会让已提交的关联报错。

服务通过 `listRoleSessions()` 列出调用方工作区内其他未归档的普通角色会话，包括每个成员的角色、名称、能力、已挂载的 coordinator、实时状态、可选上下文使用率与最新报告卡片。它跟踪下属角色会话当前轮次的助手输出，并在轮次结束后以 `agent-message` 将最终文本或简短失败状态送达 coordinator。它通过 Agent 注册表与预设注册表恢复冷会话，并合并并发的恢复请求。关联捕获的名称与能力文案是快照，因此冷会话的运行时上下文无需读取 Session。`team_report` 在 coordinator Session 中记录类型化报告并立即投递决策状态，同时抑制该轮重复的自由文本消息。

角色群任务板复用 `TeamTaskBoard`，把 coordinator Session 作为任务板根，使用角色感知的受让者解析，且不要求 Team 模式。因此这些任务共享现有 `team/task` 事件与 `agentTeam` 投影。访问任务前，通过现有去重的角色会话恢复路径恢复冷 coordinator。`teamReports` 与共享的 `agentTeam` 投影一同注册，但为 host-only 投影；它只保留每个 Agent 的最新报告，完整历史仍在 coordinator Session 日志中。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

当包级约定不够用时阅读以下页面。它们从共享子系统类型逐步进入工具表面、subagent 运行时与升级指南。

- [Agent Teams 子系统](../../../docs/subsystems/agent-team.zh.md)——持久 Team 类型与 `ctx.agentTeams`、`ctx.agentTeamRoles` 服务 API。
- [tool-agent-team 包](../tool-agent-team/README.zh.md) — 任务工具、角色消息和共享任务板策略。
- [Web Agent Team UI](../../client/ui-agent-team/README.zh.md)——手动 coordinator 挂载与任务板。
- [Subagent 运行时](../../subagent/subagent/README.zh.md)——teammate 使用的可继续子级、消息、中断与生命周期。
- [升级指南](../../../docs/upgrade-guide/v0.2.1-rc.2/agent-team-subagents/guide.zh.md)——已移除的 Team 工具、服务方法与配置键的替代方式。

-----

<a id="model-experience"></a>
## 模型体验

### 任务视图与错误

#### 模型看到什么

模型通过任务工具结果读取任务视图。host 视图和持久任务记录以 `ownerId`（Session id）标识所有者，并在可选的 `ownerName` 中保留不可变的完整名称。认领与重新分配一起保存两个字段；释放、重新打开和取消分配一起清除两个字段。缺少 `ownerName` 的历史任务显示 `ownerId`；[任务工具](../tool-agent-team/README.zh.md)向模型展示所有者名称。过期更新报告当前修订。任务更新不会结束 `wait_agent`；需要成员处理更新时，发送明确消息。

#### Token 影响

每个任务结果增加一个紧凑任务视图。任务更新不增加收件箱文本。

#### KV Cache 影响

任务记录保持在模型历史之外。任务结果追加在可复用请求前缀之后。

### 角色团队上下文与回报

#### 模型看到什么

每个普通 AT 角色会话收到一条运行时上下文，说明其角色、当前直接关系、共享任务板规则与 `team_report` 结果规则。coordinator 还会看到每个当前已挂载下属的 Session id、角色、名称与能力，以及缺少所需角色时应报告错误而不是自行代做的规则；下属会看到其 coordinator 的 Session id、角色、名称与能力，以及最终答复会自动送达的规则。该列表会在挂载、解除或归档后更新。`team_list_role_sessions` 返回目录条目，包含角色、名称、能力、所属 coordinator、实时 `running`/`idle`/`offline` 状态、可选上下文使用率与最新报告卡片。`team_task_*` 通过与子代理树相同的紧凑任务视图读写 coordinator 拥有的任务板。`team_report` 记录类型化进度或结果；`waiting`、`ready`、`blocked`、`failed` 与 `dropped` 以紧凑结构化 `agent-message` JSON 送达 coordinator，`progress` 只保留在目录条目上。`team_send_message` 面向 coordinator 时接受 `session_id` 或唯一的 `role`；角色缺失或存在多个匹配时失败，消息使用持久化的 `agent-message` relay source。未提交结果报告的已完成轮次会投递最终文本；非文本助手内容与空轮次不产生回报。

#### Token 影响

角色团队上下文随 coordinator 的当前直接下属数量增长，并增加一条稳定的任务/报告指导。`team_list_role_sessions` 仅在调用时添加目录条目行；`team_report` 增加一条紧凑结果，已投递的报告消息只把结构化 JSON 加入 coordinator。每条任务结果添加紧凑任务视图，未报告轮次的兜底只添加最终文本。

#### KV Cache 影响

角色团队上下文是在可复用系统提示词与工具 schema 之后追加的运行时上下文快照；成员关系或归档状态变化时追加一份替代快照，实时状态与最新报告不进入该快照，因此不会扰动缓存前缀。消息、任务结果与报告追加到接收方历史，不改写此前前缀。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>


这些限制说明一支团队目前不能做什么、或哪些方面需要特别的运维关注。它们是当前包约束，不是与其他协作机制的对比。

- **全量视图广播** — 每次任务变更向已连接浏览器发送完整的未删除任务板。
- **单进程** — 成员可观察共享文件系统编辑；此包不提供 worktree、远程成员、合并或文件系统锁。
- **write scope 仅作提示**——Bash、formatter、代码生成器与直接外部写入可以绕过文件版本检查；Lead 必须协调 owner 并检查最终 diff。
- **任务更新不会恢复成员** — 需要成员继续工作时发送明确消息。

- **通信限定在一棵树内**——成员不能向无关 Team 发消息；只有祖先能中断后代。
- **成员关系需要在线 Team 根**——中间创建者完成或释放后，成员保留 Team 身份；根缺失时不再属于活动 Team。
- **不会自动释放 owner**——成员不活动、interrupt、进程退出与工作失败都不会释放任务 owner。
- **历史排队消息保持未投递**——没有对应投递记录的 `team/message/queued` 记录仍可在 Lead 日志中读取，但不会有成员收到它们。
- **角色群只有一层** — coordinator 不能作为下属挂载；不支持嵌套协作。
- **不提供会话删除** — 产品通过归档移除会话；归档会解除其在角色群中的关联，取消归档不会恢复关联。
- **已挂载角色名称是快照** — 挂载后重命名会话不会刷新 coordinator 运行时上下文中捕获的名称，直到重新创建关联；在线目录会读取可用的当前名称。
- **没有绩效画像**——报告是决策快照，不是带评分的成功率；没有独立评估器时，本包不会推导 `AgentPerformanceProfile`。
- **未报告轮次回退到文本**——下属结束轮次但未提交结果报告时，非文本输出与空轮次不发送内容；失败、token 受限或被阻塞的轮次发送简短状态行。
- **角色消息仅限普通会话** — subagent 与会话侧栏（side）会话不能被挂载，也不能通过 `team_send_message` 寻址。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

本开发备注是维护者的工作上下文，明确不具权威性。

#### 未来方向

尚未决定的方向包括自动释放归属和通过 worktree 隔离文件系统；两者均未承诺。

</details>
