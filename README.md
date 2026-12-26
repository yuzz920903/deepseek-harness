# DeepSeek Harness

English | [中文](README.zh.md)

DeepSeek Harness (`dsh`) is an open-source agent harness developed by [DeepSeek AI](https://deepseek.com). This repository is a personal fork that focuses on multi-role Agent Team collaboration.

> Upstream reference: [deepseek-ai/deepseek-harness](https://github.com/deepseek-ai/deepseek-harness). The original project, plugin architecture, full documentation, and release history remain maintained by upstream.

## Agent Team roles

Agent Team provides three built-in role presets. Each preset starts an independent Session, and `AT-*` Sessions can be grouped into a team around a coordinator.

| Preset | Team position | Responsibilities |
| --- | --- | --- |
| `AT-coordinator` | Main agent | Understands the request, decomposes it across currently attached subagents, dispatches work, and integrates their reports. |
| `AT-developer` | Subagent | Implements code changes, adds and runs unit tests, and manages Git commits after relevant tests pass. |
| `AT-tester` | Subagent | Handles deployment, CI/CD, and integration testing. |

Their internal preset ids are `agent-team-coordinator`, `agent-team-developer`, and `agent-team-tester`. Other non-archived AT role Sessions can find one another through the role directory, including their role, capabilities, assigned coordinator, live status, and latest report card.

- Only `AT-coordinator` acts as a main agent and can have subordinate Sessions.
- A subagent can belong to at most one coordinator at a time.
- Teams are one level deep: a coordinator cannot become a subagent, and nested coordinators are not supported.
- An unlinked `AT-*` Session remains standalone and can be linked later.

## Create and link a team

When a new Session uses an `AT-*` preset, an inline **Link agent** dropdown appears beside the preset chip in the New Session row.

1. Creating an `AT-coordinator` lets you select one or more completed, unattached `AT-*` subagent Sessions.
2. Creating a subagent lets you select one completed `AT-coordinator`.
3. Selecting the target and choosing **Confirm** sends the first message — `Linked to …` in English or `已关联到…会话` in Chinese — which completes Session creation and establishes the link. If that message fails, the link is rolled back for retry.
4. Choosing no target is also valid: closing the dropdown leaves the Session blank and the dropdown available. After you send a message yourself, the dropdown disappears; later linking and changes use the workspace Session menus described below.

Existing Sessions use the workspace Session context menu. On a coordinator, **Manage team roles…** lists attached Sessions and lets you remove one at a time. On a subagent, **Assign to coordinator…** lets you choose a coordinator or remove the current association.

## Collaborate with the team

In typical use, you only talk to the `AT-coordinator`. The coordinator understands the request, splits it into tasks based on the roles and capabilities currently attached to it, dispatches the work, and summarizes the reports it receives.

### Shared task board

A coordinator and its attached subagents share one durable task board without requiring the general Agent teamwork switch. Members can create tasks, declare dependencies, set advisory workspace-relative write scopes, claim ready work, and update status; the coordinator can reassign tasks to itself or an eligible member. Every update checks the current revision, so stale changes cannot overwrite newer progress.

### Structured reports

Attached subagents use `team_report` to send structured progress and outcomes. Each report can include verification commands and results, artifact references, a blocker with the responsible party and optional smallest action, a next action, and whether the work is retryable.

| Report state | Meaning |
| --- | --- |
| `progress` | Work is continuing; updates the latest report card without interrupting the coordinator. |
| `waiting` | The turn ended while waiting for new input or an external event. |
| `ready` | The result is ready for review, integration, or delivery. |
| `blocked` | Work cannot continue without a decision, permission, dependency, or environment change. |
| `failed` | Execution failed; the report explains the failure and whether retry is possible. |
| `dropped` | The work is no longer needed or is outside the assigned scope. |

Reports are stored as `team/report` events in the coordinator Session log. Decision states (`waiting`, `ready`, `blocked`, `failed`, and `dropped`) reach the coordinator immediately as compact structured messages; `progress` stays on the report card. If a subagent finishes a turn without submitting a report, its final text or a short failure status is relayed automatically; empty or non-text turns send no report.

### Membership changes and missing roles

Whenever a Session is linked, detached, or archived, the coordinator's runtime context updates to the current subordinate list.

- Archiving a subagent automatically detaches it; unarchiving does not restore the old association.
- If a required role is missing, the coordinator adjusts the plan and assigns the work to a suitable attached role. When no suitable role exists, it reports the missing role instead of doing that role's work itself.
- Tool calls targeting a missing role fail instead of falling back to another role.

## State layers and event stream

Team coordination is organized into three layers so the coordinator can see who a member is, whether it is available, and what it recently produced:

| Layer | Contents | How it is used |
| --- | --- | --- |
| Role state | Role, label, capabilities, and assigned coordinator | Stored durably with the association and shown in the coordinator and subagent context; refreshed after attach, detach, or archive. |
| Runtime state | `running`, `idle`, or `offline` status and optional context usage | Available through the role-session directory so the coordinator can choose available members. |
| Outcome state | Verification, artifacts, blockers, next actions, and retryability | Appended to the coordinator Session event log as reports; the latest report for each member is projected for quick inspection. |

Task and report state reuse DSH's existing Session event stream and projections instead of creating a separate store, so histories remain replayable. Reports are decision snapshots, not scored performance profiles; without an independent evaluator, the system does not compute a performance score.

## Composer shortcuts

| Shortcut | Action |
| --- | --- |
| `Enter` | Inserts a newline. |
| `Ctrl+Enter` (Windows/Linux) or `Cmd+Enter` (macOS) | Sends the message using the same primary behavior as the Send button. While the agent is busy, it uses the configured **Send behavior while busy** mode: Queue or Steer. |
| `Shift+Enter` | Alternate send gesture. While the agent is busy, it uses the complementary Queue or Steer mode; with an empty draft while busy, it steers all queued messages. |

The shortcut panel, composer placeholders, and settings descriptions match these bindings.

<a id="run"></a>

<a id="run-from-source"></a>

## Run from source

```sh
git clone https://github.com/yuzz920903/deepseek-harness.git
cd deepseek-harness
pnpm install
pnpm run build
pnpm dsh web
```

`pnpm run build` prepares the repository artifacts, and `pnpm dsh web` starts the Web UI from those artifacts. Review [SAFETY.md](SAFETY.md) before running the project.

## Further reading

- [Agent Teams subsystem](docs/subsystems/agent-team.md)
- [Agent Team service](packages/team/agent-team/README.md)
- [Agent Team tools](packages/team/tool-agent-team/README.md)
- [Agent Team Web UI](packages/client/ui-agent-team/README.md)
- [Composer behavior](packages/client/ui-conversation/README.md)

## License

This fork retains the upstream [MIT license](LICENSE) and [third-party notices](THIRD_PARTY_NOTICES.md).
