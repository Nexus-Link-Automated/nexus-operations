# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""The arithmetic of a timer's two clocks, on an `SLATimer` in memory (the caller saves it).

A timer moves forward by events in time order. Each primitive first `advance`s the clocks to the event's instant
(adding the open time since the checkpoint to each clock that runs, and noting a warning or due instant passed on
the way), then changes the state:

- `apply_state(t, closed, paused)`: the primary work item's state at `t`. Closed (completed or cancelled) stops the
  resolution clock (and an unanswered first response: closing the request answers it); leaving closed again reopens
  it, and the resolution clock continues from the open time it had (the closed time does not count). Paused stops
  both clocks until the state changes again.
- `apply_response(t)`: a first response; stops the first response clock.
- `apply_archive(t)`: the request was archived; closed for good.

After each, `project` works out when each running clock will reach its warning and its target, from the checkpoint,
in open time. Those instants are what the beat task waits for (`next_check_at`).

Replaying the same events from the start (`replay` in `plane.sla.services`) runs the same primitives, so the
incremental result and the replayed one are the same.
"""

from __future__ import annotations

from datetime import datetime, timedelta

from plane.sla.calendar import ALWAYS, Calendar, add_business_time, business_time
from plane.sla.models import METRICS, Metric, SLATimer

ZERO = timedelta(0)


def warning_target(target: timedelta | None, percent: int) -> timedelta | None:
    if target is None:
        return None
    percent = min(max(int(percent or 0), 1), 99)
    return timedelta(microseconds=target // timedelta(microseconds=1) * percent // 100)


def clock_runs(timer: SLATimer, metric) -> bool:
    return timer.running and timer.get(metric, "stopped_at") is None


def advance(timer: SLATimer, at: datetime, calendar: Calendar) -> None:
    """Add the open time in [checkpoint, at) to each running clock; note the warning and due instants passed."""
    if at <= timer.checkpoint_at:
        return
    if timer.running:
        gained = business_time(calendar, timer.checkpoint_at, at)
        for metric in METRICS:
            if timer.get(metric, "stopped_at") is not None:
                continue
            timer.put(metric, "elapsed", timer.get(metric, "elapsed") + gained)
            _note_crossings(timer, metric, at)
    timer.checkpoint_at = at


def _note_crossings(timer: SLATimer, metric, at: datetime) -> None:
    warn_at, due_at = timer.get(metric, "warn_at"), timer.get(metric, "due_at")
    # Strictly before: a clock that reaches its target exactly when it stops has met it.
    if warn_at is not None and warn_at < at and timer.get(metric, "warned_at") is None:
        timer.put(metric, "warned_at", warn_at)
    if due_at is not None and due_at < at and timer.get(metric, "breached_at") is None:
        timer.put(metric, "breached_at", due_at)


def project(timer: SLATimer, calendar: Calendar, warning_percent: int) -> None:
    """The warning and due instants of each running clock, and when the beat task must look next."""
    for metric in METRICS:
        target = timer.get(metric, "target")
        warn_at = due_at = None
        if target is not None and clock_runs(timer, metric):
            elapsed = timer.get(metric, "elapsed")
            due_at = _instant(timer, calendar, target - elapsed, timer.get(metric, "breached_at"))
            warn = warning_target(target, warning_percent)
            warn_at = _instant(timer, calendar, warn - elapsed, timer.get(metric, "warned_at"))
        timer.put(metric, "warn_at", warn_at)
        timer.put(metric, "due_at", due_at)
    timer.next_check_at = next_check(timer)


def _instant(timer: SLATimer, calendar: Calendar, left: timedelta, crossed: datetime | None) -> datetime | None:
    if left > ZERO:
        return add_business_time(calendar, timer.checkpoint_at, left)
    # Already reached: keep the instant it was reached (or, never noted, now).
    return crossed or timer.checkpoint_at


def next_check(timer: SLATimer) -> datetime | None:
    """The earliest crossing not handled yet: a projected one, or one noted but not sent."""
    candidates = []
    for metric in METRICS:
        for crossed, sent, projected in (
            ("warned_at", "warning_sent", "warn_at"),
            ("breached_at", "breach_sent", "due_at"),
        ):
            if timer.get(metric, sent):
                continue
            instant = timer.get(metric, crossed) or timer.get(metric, projected)
            if instant is not None:
                candidates.append(instant)
    return min(candidates) if candidates else None


def apply_state(timer: SLATimer, at: datetime, *, closed: bool, paused: bool, calendar: Calendar) -> None:
    advance(timer, at, calendar)
    closed = closed or timer.request_archived
    if closed and not timer.closed:
        timer.closed = True
        timer.res_stopped_at = at
        if timer.fr_stopped_at is None:
            timer.fr_stopped_at = at
    elif not closed and timer.closed:
        timer.closed = False
        timer.res_stopped_at = None
        timer.reopened_count += 1
    timer.paused = paused and not timer.closed


def apply_response(timer: SLATimer, at: datetime, calendar: Calendar) -> None:
    if at < timer.started_at:
        return
    advance(timer, at, calendar)
    if timer.fr_stopped_at is None:
        timer.fr_stopped_at = at


def apply_archive(timer: SLATimer, at: datetime, calendar: Calendar) -> None:
    timer.request_archived = True
    apply_state(timer, at, closed=True, paused=False, calendar=calendar)


def reset(timer: SLATimer, started_at: datetime, targets: dict) -> None:
    """Back to the start, before a replay."""
    timer.started_at = started_at
    timer.checkpoint_at = started_at
    timer.paused = False
    timer.closed = False
    timer.request_archived = False
    timer.reopened_count = 0
    for metric in METRICS:
        timer.put(metric, "target", targets.get(metric))
        timer.put(metric, "elapsed", ZERO)
        for name in ("stopped_at", "warn_at", "due_at", "warned_at", "breached_at"):
            timer.put(metric, name, None)


# --------------------------------------------------------------------------- reading a timer


def elapsed_now(timer: SLATimer, metric, now: datetime, calendar: Calendar = ALWAYS) -> timedelta:
    elapsed = timer.get(metric, "elapsed")
    if clock_runs(timer, metric) and now > timer.checkpoint_at:
        elapsed += business_time(calendar, timer.checkpoint_at, now)
    return elapsed


STATUSES = ("none", "running", "warning", "paused", "met", "breached")


def metric_status(timer: SLATimer, metric, now: datetime) -> str:
    """none (not measured), running, warning, paused, met, breached. Uses the stored instants only."""
    if timer.get(metric, "target") is None:
        return "none"
    breached = timer.get(metric, "breached_at")
    due_at, warn_at = timer.get(metric, "due_at"), timer.get(metric, "warn_at")
    if timer.get(metric, "stopped_at") is not None:
        return "breached" if breached else "met"
    if breached or (due_at is not None and due_at < now and timer.running):
        return "breached"
    if timer.paused:
        return "paused"
    if timer.get(metric, "warned_at") or (warn_at is not None and warn_at < now and timer.running):
        return "warning"
    return "running"


_RANK = {"breached": 5, "warning": 4, "paused": 3, "running": 2, "met": 1, "none": 0}


def overall_status(timer: SLATimer, now: datetime) -> str:
    """The worst of the two clocks: breached, warning, paused, running, met, or none."""
    statuses = [metric_status(timer, metric, now) for metric in METRICS]
    return max(statuses, key=lambda status: _RANK[status])


def remaining(timer: SLATimer, metric, now: datetime, calendar: Calendar) -> timedelta | None:
    """Open time left to the target (negative: overdue by), None when not measured."""
    target = timer.get(metric, "target")
    if target is None:
        return None
    return target - elapsed_now(timer, metric, now, calendar)


__all__ = [
    "Metric",
    "STATUSES",
    "advance",
    "apply_archive",
    "apply_response",
    "apply_state",
    "clock_runs",
    "elapsed_now",
    "metric_status",
    "next_check",
    "overall_status",
    "project",
    "remaining",
    "reset",
    "warning_target",
]
