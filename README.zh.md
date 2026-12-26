# DeepSeek Harness

[English](README.md) | 中文

DeepSeek Harness（`dsh`）是由 [DeepSeek AI](https://deepseek.com) 开发的开源 agent harness（智能体框架）。本仓库是基于官方代码的个人 fork，重点提供多角色 Agent Team 协作能力。

> 上游引用：[deepseek-ai/deepseek-harness](https://github.com/deepseek-ai/deepseek-harness)。原始项目、插件架构、完整文档与发布历史仍由上游维护。

## Agent Team 角色群

Agent Team 提供三个内置角色预设。每个预设都会创建一个独立会话，`AT-*` 会话可以围绕一个 coordinator 组建团队。

| 预设 | 团队定位 | 主要职责 |
| --- | --- | --- |
| `AT-coordinator` | 主 Agent | 理解需求，根据当前挂载下属的角色与能力拆分任务、分派工作，并汇总回报。 |
| `AT-developer` | 子 Agent | 编写和修改代码，补充并运行单元测试，在相关测试通过后管理 Git 提交。 |
| `AT-tester` | 子 Agent | 负责部署、CI/CD 与集成测试。 |

对应的内部预设 id 为 `agent-team-coordinator`、`agent-team-developer` 与 `agent-team-tester`。其他未归档的 AT 角色会话可以通过角色目录互相发现，查看角色、能力、所属 coordinator、实时状态与最新报告摘要。

- 只有 `AT-coordinator` 是主 Agent，可以下挂其他角色会话。
- 一个子 Agent 同一时间最多属于一个 coordinator。
- 团队结构为单层：coordinator 不能成为子 Agent，也不支持嵌套 coordinator。
- 未关联的 `AT-*` 会话保持游离状态，可以稍后再挂载。

## 创建并关联团队

新建会话并选择 `AT-*` 预设时，新建会话行的预设芯片旁会直接显示**关联 Agent**下拉框。

1. 新建 `AT-coordinator` 时，可以勾选一个或多个已完成创建且尚未挂载的 `AT-*` 子 Agent 会话。
2. 新建子 Agent 时，可以选择一个已完成创建的 `AT-coordinator`。
3. 选好目标并点击**确定**后，DSH 会以首条消息——英文为 `Linked to …`，中文为 `已关联到…会话`——完成会话创建并建立关联。若首条消息发送失败，关联会回滚，便于重试。
4. 也可以不选择目标：直接关闭下拉框后，会话保持空白，下拉框仍可再次打开。自行发送消息后，下拉框会隐藏；后续的关联与调整通过下面介绍的工作区会话菜单完成。

已有会话通过工作区中的会话右键菜单管理。在 coordinator 上选择**管理团队角色**，可以查看已挂载会话并逐项解除；在子 Agent 上选择**挂载到 coordinator**，可以选择 coordinator 或解除当前关联。

## 团队协作

日常使用时，通常只需要与 `AT-coordinator` 对话。coordinator 会理解需求，根据当前挂载角色及其能力拆分任务、下发给合适的成员，并在收到回报后汇总结果。

### 共享任务板

coordinator 与其挂载的子 Agent 共享一块持久任务板，无需额外开启通用「智能体团队协作」开关。成员可以创建任务、声明依赖、设置建议性的工作区相对写入范围 `write_scopes`、领取就绪任务并更新状态；coordinator 可以把任务重新分配给自己或合适的成员。每次更新都会检查当前版本，避免旧状态覆盖新进展。

### 结构化报告

已挂载的子 Agent 使用 `team_report` 提交结构化进度与结果。每份报告可以包含验证命令及结果、产物引用、阻塞原因与可解除方、可选的最小操作、下一步动作，以及是否可以重试。

| 报告状态 | 含义 |
| --- | --- |
| `progress` | 工作仍在进行；只更新最新报告摘要，不打断 coordinator。 |
| `waiting` | 本轮结束，正在等待新输入或外部事件。 |
| `ready` | 结果已就绪，可进入评审、集成或交付。 |
| `blocked` | 缺少决策、权限、依赖或环境条件，工作无法继续。 |
| `failed` | 执行失败；报告会说明失败原因及是否可重试。 |
| `dropped` | 工作已不再需要，或已超出当前任务范围。 |

报告会作为 `team/report` 事件保存在 coordinator 会话日志中。`waiting`、`ready`、`blocked`、`failed` 与 `dropped` 等决策状态会以精简的结构化消息立即送达 coordinator；`progress` 则保留在报告卡片上。若子 Agent 结束时没有提交报告，其最终文本或简短失败状态会自动转达；空轮次或非文本输出不会产生报告。

### 成员变化与角色缺失

每当会话被挂载、解除挂载或归档，coordinator 的运行时上下文都会更新为当前下属列表。

- 归档子 Agent 会自动解除挂载；取消归档不会恢复原关联。
- 如果缺少必需角色，coordinator 会调整计划并把工作分配给合适的已挂载角色；若没有合适角色，则会明确报告缺失角色，而不会自行代做该角色的工作。
- 针对不存在角色的工具调用会明确报错，不会改用其他角色。

## 状态分层与事件流

团队协作状态按三个层次组织，使 coordinator 能同时了解成员是谁、当前是否可用，以及最近产出了什么：

| 层次 | 内容 | 使用方式 |
| --- | --- | --- |
| 角色状态 | 角色、名称、能力与所属 coordinator | 随关联一起持久保存，并出现在 coordinator 与子 Agent 的上下文中；挂载、解除或归档后刷新。 |
| 运行状态 | `running`、`idle` 或 `offline` 状态，以及可选的上下文使用率 | 通过角色会话目录查询，供 coordinator 选择当前可用的成员。 |
| 结果状态 | 验证结果、产物、阻塞原因、下一步与可重试性 | 以报告形式追加到 coordinator 会话事件日志，并投影出每个成员的最新报告供快速查看。 |

任务与报告状态复用 DSH 现有的会话事件流与投影，不需要另建独立存储，历史记录可以回放。报告是决策快照，不是带评分的绩效画像；没有独立评估器时，系统不会自动计算成员绩效分。

## 输入框快捷键

| 快捷键 | 效果 |
| --- | --- |
| `Enter` | 换行。 |
| `Ctrl+Enter`（Windows/Linux）或 `Cmd+Enter`（macOS） | 发送消息，与发送按钮的主行为一致。Agent 运行中时，按设置中的**繁忙时的发送行为**执行排队发送或插话发送。 |
| `Shift+Enter` | 备用发送手势。Agent 运行中时，使用与主手势互补的排队发送或插话发送；运行中且草稿为空时，将全部排队消息以插话方式发送。 |

快捷键面板、输入框占位提示与设置说明都使用这一组按键约定。

<a id="run"></a>

<a id="run-from-source"></a>

## 从源码运行

```sh
git clone https://github.com/yuzz920903/deepseek-harness.git
cd deepseek-harness
pnpm install
pnpm run build
pnpm dsh web
```

`pnpm run build` 会准备仓库产物，`pnpm dsh web` 会直接使用这些产物启动 Web UI。运行前请阅读[安全说明](SAFETY.zh.md)。

## 进一步阅读

- [Agent Teams 子系统](docs/subsystems/agent-team.zh.md)
- [Agent Team 服务](packages/team/agent-team/README.zh.md)
- [Agent Team 工具](packages/team/tool-agent-team/README.zh.md)
- [Agent Team Web UI](packages/client/ui-agent-team/README.zh.md)
- [Composer 行为](packages/client/ui-conversation/README.zh.md)

## 许可证

本 fork 保留上游的 [MIT 许可证](LICENSE) 与[第三方声明](THIRD_PARTY_NOTICES.md)。
