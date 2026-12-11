# plane.sla: SLA timers on customer requests

An **SLA policy** says how fast a workspace answers and resolves its customers' requests. Each customer request gets a
**timer** with two clocks, **first response** and **resolution**, measured in the policy's open time (24/7, or
business hours in a time zone minus holidays). When a clock passes the policy's warning threshold or its target, the
timer records a **warning** or **breach** once, sends the automation event `sla.warning` / `sla.breached` (triggers
`sla_warning` / `sla_breached`), and runs the policy's default escalation: a post in a Messages channel and an inbox
notification to the assignees.

## Layout

| Path | Contents |
|---|---|
| `models.py` | `SLAPolicy`, `SLATimer` (one per customer request), `SLAEvent` (one per warning or breach crossed) |
| `calendar.py` | Business-hours arithmetic: open time between two instants, and the instant N of open time later |
| `clock.py` | A timer's clocks moved on by events (state, response, archive), the projected warning and due instants |
| `policies.py` | Checking a policy's fields, which policy applies to a request, which states pause |
| `services.py` | Syncing a request's timer (replay), work item activity, the beat check, reconcile, recompute |
| `escalation.py` | The automation event and the default escalation of a warning or breach |
| `triggers.py` | The automation triggers `sla_warning` and `sla_breached` |
| `signals.py` | A customer request saved syncs its timer |
| `tasks.py` | `check_sla_timers` (every minute), `sync_sla_request`, `recompute_sla_timers`, `emit_sla_event` |
| `access.py`, `serializers.py`, `views.py`, `urls/` | Endpoints, mounted on `/api/v1/` (tokens) and `/api/` (web app) |

## Policies

Tried in order (`sort_order`, changed with `reorder`); the **first enabled policy whose conditions all hold** applies.

| Field | |
|---|---|
| `match` | `customer_ids`; `customer_properties` `[{"property_id", "values"}]` (a customer value, or an option's id or name, case-insensitive; e.g. a "Tier" property with `["Gold"]`); `priorities` (of the primary work item); `project_ids` (of the primary work item). Empty: every request. A request with no work item yet has no priority or project, so a policy that asks for one applies once a work item is linked (the clocks still count from the request's creation). |
| `first_response_minutes`, `resolution_minutes` | Targets in minutes of open time; one may be empty (not measured), not both |
| `use_business_hours`, `timezone`, `business_hours`, `holidays` | 24/7 when `use_business_hours` is false. Otherwise `business_hours` `[{"weekday": 0-6 (Monday 0), "start": "HH:MM", "end": "HH:MM"}]` (up to `24:00`, several per day) in the IANA `timezone`, closed on `holidays` (`YYYY-MM-DD`, local dates) |
| `pause_states` | `[{"state_id"}]` or `[{"name", "group"}]` (any project's state with that name, case-insensitive, in that group if given): both clocks stop while the primary work item is in one |
| `warning_percent` | 1–99, default 80 |
| `escalation` | `{"channel_id", "notify_assignees", "on_warning", "on_breach"}`: the default escalation without rules |

Changing anything but the name, description or escalation bumps the policy's `version` and replays every open
request of the workspace in batches (`recompute_sla_timers`). Resolved requests keep their result.

## What the clocks measure

- **Start**: when the customer request was created. A timer is made for every request of a workspace that has at
  least one enabled policy (requests already resolved when the first policy is created get none).
- **Primary work item**: the request's earliest linked work item that still exists. Its state counts from the moment
  it was linked; before that the clocks run.
- **First response**: the first **state change or comment** on any of the request's linked work items, made at or
  after the request was created and that work item was linked, by an **active workspace member or admin** (not a
  guest, not a bot or agent, not the person who recorded the request). Every comment counts: Plane comments have no
  internal/public split in the web app. Resolving the request also stops the first response clock (closing is an
  answer).
- **Resolution**: stops when the primary work item moves to a **completed or cancelled** state, or the request is
  **archived**.
- **Pause**: both clocks stop while the primary work item is in a pause state, and resume when it leaves.
- **Reopened** (the primary work item leaves completed/cancelled): the resolution clock **continues** from the open
  time it had; the time spent resolved does not count. It is not restarted, so reopening cannot hide slow handling. A
  breach already recorded stays recorded; `reopened_count` counts reopenings.
- **Met / breached**: a clock that stops at or before its target is met; one that passes its target is breached at
  the instant it passed it (and stays breached when it stops later).
- **Warning**: at `warning_percent` of the target.
- **Daylight saving**: hours are local; a local time in a spring-forward gap counts as moved forward by the gap, and
  a repeated autumn time at its first occurrence. 24/7 counts real elapsed time.

## How timers move

- Incrementally: `issue_activity` calls `on_work_item_activity` once a change's activities are saved; state
  changes of a primary work item and responses move the clocks to the activity's time and change their state. A
  priority change re-chooses the policy.
- By replay (`services.replay`): the request's events (link, state activities, the first response, archive) applied
  from the start with the same primitives. Used when the policy, its version, the primary work item or the archive
  flag changed, and when an activity arrives older than the timer's checkpoint.
- Reconcile (every minute, in `check_sla_timers`): customer links, property values and request deletions are made
  with bulk queries that send no signals; rows created, changed or deleted since the last pass (with a five-minute
  overlap) sync their requests. Each source keeps its own cursor and is read oldest first, at most 200 rows a pass:
  a bigger burst is worked through over the next passes (syncs beyond 300 a pass are queued as tasks).

## Warnings, breaches, escalation

`check_sla_timers` runs every minute: timers whose `next_check_at` has come (a partial index) are locked with
`skip_locked`, moved on to now, and each crossing not handled yet gets one `SLAEvent` (unique per timer, metric,
kind and crossing instant), then after commit `emit_sla_event`:

1. The automation event, when the workspace has a rule listening. `sla_warning` / `sla_breached` take an optional
   `metric` (`first_response`, `resolution`) and `policy_id`. The event's work item is the primary one (project
   and workspace rules); without one, only workspace rules see it. Template variables: `sla.policy`, `sla.metric`,
   `sla.due`, `sla.time_left`, `sla.overdue_by`, and in **workspace rules only** `customer.name` and
   `customer_request.name`. Condition fields: `sla.metric`, `sla.policy_id`, `customer_request.customer_id`. Rules
   can reassign, change priority, comment, post, call a webhook and so on. The event itself carries ids, not names:
   run logs show it to members, and project rules are made by project admins, while customer data is for workspace
   admins.
2. The default escalation (once per event, under a row lock): with `channel_id`, an automatic message in that
   channel (readers who cannot see the work item read only that an SLA alert was posted about one); with
   `notify_assignees`, an inbox notification to each assignee who is a project member. `on_warning` / `on_breach`
   switch either kind off. Neither names the customer or the request (their readers are project members, or
   everyone in the channel when the request has no work item yet); admins find the request in the SLA timers.

No duplicates: the timer row is locked while a crossing is marked handled, the event row is unique, the automation
run is unique per `(rule, "sla:<event id>")`, and the escalation sets `escalated_at` under a lock. A warning first
noticed together with its breach (the beat was down), or after its clock already stopped, is recorded without being
sent. Crossings a replay finds
after a **policy change** are recorded silently (no burst of escalations); crossings found when a request's own
inputs change (a work item linked, a priority change) are sent.

## Permissions

| Who | Can |
|---|---|
| Workspace admins | Manage policies; the timer list, a timer's events, the report and the CSV export; customer and request names everywhere |
| Members | Read policies; the timers on work items they can see (project members), without customer or request names |
| Guests | Nothing (403): customers may be guests of the workspace |

## Endpoints

On `/api/v1/` (personal access tokens) and `/api/` (the web app), under `workspaces/<slug>/`:

| Method and path | |
|---|---|
| `GET, POST sla-policies/` | list (in order), create |
| `POST sla-policies/reorder/` | `{"policy_ids": [...]}`, every policy once |
| `GET, PATCH, DELETE sla-policies/<id>/` | read, change, delete |
| `GET sla/timers/` | `status` (open, closed, running, warning, paused, breached, met), `policy_id`, `customer_id`, `customer_request_id`, `work_item_id`, `project_id`; paginated |
| `GET sla/timers/<id>/` | one timer with its warnings and breaches |
| `GET sla/report/` | `from`, `to` (`YYYY-MM-DD`, on the start date; default the last 180 days), `policy_id`, `customer_id`: open timers by status, met / breached / breach rate by policy, customer and month |
| `GET sla/report/export/` | the same period's timers as CSV (the timer list's filters apply) |
| `GET projects/<project_id>/work-items/<id>/sla/` | the timers of the requests the work item is linked to |
| `GET projects/<project_id>/sla-badges/?work_item_ids=a,b` | the most urgent clock per work item, for list views |

A timer's JSON has `status` (the worst of its clocks), `paused`, `closed`, `policy`, `work_item`, `customer`,
`customer_request`, and per clock (`first_response`, `resolution`): `status` (none, running, warning, paused, met,
breached), `target_minutes`, `elapsed_seconds` and `remaining_seconds` (open time; negative when overdue),
`due_at`, `warn_at`, `stopped_at`, `breached_at`.
