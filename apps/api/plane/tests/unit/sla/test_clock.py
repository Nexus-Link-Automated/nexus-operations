# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""A timer's clocks moved on event by event, in business hours: pauses, closing, reopening, crossings."""

from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

import pytest

from plane.sla import clock
from plane.sla.calendar import ALWAYS, Calendar
from plane.sla.models import Metric, SLATimer

BERLIN = ZoneInfo("Europe/Berlin")
H = timedelta(hours=1)
M = timedelta(minutes=1)
FR, RES = Metric.FIRST_RESPONSE, Metric.RESOLUTION
OFFICE = Calendar.build(
    use_business_hours=True,
    timezone="Europe/Berlin",
    hours=[{"weekday": day, "start": "09:00", "end": "17:00"} for day in range(5)],
)


def at(*args):
    return datetime(*args, tzinfo=BERLIN)


def timer(start, fr=H, res=4 * H, calendar=OFFICE, percent=80):
    item = SLATimer(started_at=start, checkpoint_at=start, policy_id=None)
    clock.reset(item, start, {FR: fr, RES: res})
    clock.project(item, calendar, percent)
    return item


def state(item, when, calendar=OFFICE, closed=False, paused=False):
    clock.apply_state(item, when, closed=closed, paused=paused, calendar=calendar)
    clock.project(item, calendar, 80)


def respond(item, when, calendar=OFFICE):
    clock.apply_response(item, when, calendar)
    clock.project(item, calendar, 80)


def advance(item, when, calendar=OFFICE):
    clock.advance(item, when, calendar)
    clock.project(item, calendar, 80)


@pytest.mark.unit
class TestProjection:
    def test_due_and_warning_in_business_hours(self):
        # Made Monday 08:00, before opening: first response due 10:00, warned at 80% (09:48).
        item = timer(at(2026, 1, 5, 8))
        assert item.fr_due_at == at(2026, 1, 5, 10)
        assert item.fr_warn_at == at(2026, 1, 5, 9, 48)
        assert item.res_due_at == at(2026, 1, 5, 13)
        assert item.next_check_at == at(2026, 1, 5, 9, 48)

    def test_made_late_on_friday(self):
        item = timer(at(2026, 1, 9, 16, 30))
        assert item.fr_due_at == at(2026, 1, 12, 9, 30)

    def test_no_target_no_due(self):
        item = timer(at(2026, 1, 5, 8), fr=None)
        assert item.fr_due_at is None and item.fr_warn_at is None
        assert clock.metric_status(item, FR, at(2026, 1, 5, 12)) == "none"

    def test_statuses_as_time_passes(self):
        item = timer(at(2026, 1, 5, 8))
        assert clock.metric_status(item, FR, at(2026, 1, 5, 9, 30)) == "running"
        assert clock.metric_status(item, FR, at(2026, 1, 5, 9, 50)) == "warning"
        assert clock.metric_status(item, FR, at(2026, 1, 5, 10, 1)) == "breached"
        assert clock.overall_status(item, at(2026, 1, 5, 10, 1)) == "breached"


@pytest.mark.unit
class TestResponse:
    def test_met_in_time(self):
        item = timer(at(2026, 1, 5, 8))
        respond(item, at(2026, 1, 5, 9, 30))
        assert item.fr_stopped_at == at(2026, 1, 5, 9, 30)
        assert item.fr_elapsed == 30 * M
        assert item.fr_breached_at is None
        assert clock.metric_status(item, FR, at(2026, 1, 6)) == "met"
        assert item.fr_due_at is None

    def test_met_exactly_at_the_target(self):
        item = timer(at(2026, 1, 5, 9))
        respond(item, at(2026, 1, 5, 10))
        assert clock.metric_status(item, FR, at(2026, 1, 6)) == "met"

    def test_late_response_is_a_breach_at_the_due_time(self):
        item = timer(at(2026, 1, 5, 8))
        respond(item, at(2026, 1, 5, 11))
        assert item.fr_breached_at == at(2026, 1, 5, 10)
        assert item.fr_warned_at == at(2026, 1, 5, 9, 48)
        assert clock.metric_status(item, FR, at(2026, 1, 6)) == "breached"

    def test_a_response_before_the_start_does_not_count(self):
        item = timer(at(2026, 1, 5, 10))
        respond(item, at(2026, 1, 5, 9))
        assert item.fr_stopped_at is None


@pytest.mark.unit
class TestPause:
    def test_pause_and_resume_across_closed_hours(self):
        # Monday 15:00, resolution 4h. 1h runs, paused 16:00 to Tuesday 10:00, resolved Tuesday 12:00: 3h, met.
        item = timer(at(2026, 1, 5, 15))
        state(item, at(2026, 1, 5, 16), paused=True)
        assert item.res_due_at is None and item.next_check_at == at(2026, 1, 5, 15, 48)
        state(item, at(2026, 1, 6, 10))
        assert item.res_elapsed == H
        assert item.res_due_at == at(2026, 1, 6, 13)
        state(item, at(2026, 1, 6, 12), closed=True)
        assert item.res_elapsed == 3 * H
        assert clock.metric_status(item, RES, at(2026, 1, 7)) == "met"

    def test_the_same_without_the_pause_breaches(self):
        item = timer(at(2026, 1, 5, 15))
        state(item, at(2026, 1, 6, 12), closed=True)
        assert item.res_elapsed == 5 * H
        assert item.res_breached_at == at(2026, 1, 6, 11)
        assert clock.metric_status(item, RES, at(2026, 1, 7)) == "breached"

    def test_a_pause_entirely_in_closed_hours_changes_nothing(self):
        item = timer(at(2026, 1, 5, 15))
        state(item, at(2026, 1, 5, 20), paused=True)
        state(item, at(2026, 1, 6, 8))
        assert item.res_due_at == at(2026, 1, 6, 11)

    def test_paused_status(self):
        item = timer(at(2026, 1, 5, 15))
        state(item, at(2026, 1, 5, 15, 10), paused=True)
        assert clock.metric_status(item, RES, at(2026, 1, 9)) == "paused"
        assert clock.remaining(item, RES, at(2026, 1, 9), OFFICE) == 4 * H - 10 * M

    def test_a_breach_stays_a_breach_while_paused(self):
        item = timer(at(2026, 1, 5, 9))
        advance(item, at(2026, 1, 5, 14))
        state(item, at(2026, 1, 5, 14), paused=True)
        assert item.res_breached_at == at(2026, 1, 5, 13)
        assert clock.metric_status(item, RES, at(2026, 1, 6)) == "breached"


@pytest.mark.unit
class TestCloseAndReopen:
    def test_closing_answers_an_unanswered_first_response(self):
        item = timer(at(2026, 1, 5, 9))
        state(item, at(2026, 1, 5, 9, 30), closed=True)
        assert item.fr_stopped_at == at(2026, 1, 5, 9, 30)
        assert clock.overall_status(item, at(2026, 1, 6)) == "met"

    def test_reopening_continues_the_resolution_clock(self):
        # Resolved after 3h, reopened the next day: the clock goes on from 3h, the closed time does not count.
        item = timer(at(2026, 1, 5, 9))
        state(item, at(2026, 1, 5, 12), closed=True)
        state(item, at(2026, 1, 6, 10))
        assert not item.closed and item.res_stopped_at is None and item.reopened_count == 1
        assert item.res_elapsed == 3 * H
        assert item.res_due_at == at(2026, 1, 6, 11)
        # The first response stays answered.
        assert item.fr_stopped_at == at(2026, 1, 5, 12)

    def test_reopened_and_closed_late(self):
        item = timer(at(2026, 1, 5, 9))
        state(item, at(2026, 1, 5, 12), closed=True)
        state(item, at(2026, 1, 6, 10))
        state(item, at(2026, 1, 6, 15), closed=True)
        assert item.res_breached_at == at(2026, 1, 6, 11)
        assert clock.metric_status(item, RES, at(2026, 1, 7)) == "breached"

    def test_archived_stays_closed(self):
        item = timer(at(2026, 1, 5, 9))
        clock.apply_archive(item, at(2026, 1, 5, 10), OFFICE)
        state(item, at(2026, 1, 5, 11))
        assert item.closed and item.res_stopped_at == at(2026, 1, 5, 10)


@pytest.mark.unit
class TestCrossings:
    def test_advance_notes_crossings_and_next_check_follows(self):
        item = timer(at(2026, 1, 5, 9), fr=None, res=H, calendar=ALWAYS)
        assert item.next_check_at == at(2026, 1, 5, 9, 48)
        advance(item, at(2026, 1, 5, 9, 50), ALWAYS)
        assert item.res_warned_at == at(2026, 1, 5, 9, 48)
        # Noted but not sent yet: the beat must still look now.
        assert item.next_check_at == at(2026, 1, 5, 9, 48)
        item.res_warning_sent = True
        assert clock.next_check(item) == at(2026, 1, 5, 10)
        advance(item, at(2026, 1, 5, 10, 5), ALWAYS)
        assert item.res_breached_at == at(2026, 1, 5, 10)
        item.res_breach_sent = True
        assert clock.next_check(item) is None

    def test_advancing_in_steps_equals_advancing_at_once(self):
        a = timer(at(2026, 1, 5, 8), fr=3 * H, res=20 * H)
        b = timer(at(2026, 1, 5, 8), fr=3 * H, res=20 * H)
        when = at(2026, 1, 5, 8)
        while when < at(2026, 1, 9, 18):
            when += timedelta(minutes=97)
            advance(a, when)
        advance(b, when)
        for name in ("elapsed", "warned_at", "breached_at", "due_at"):
            assert a.get(FR, name) == b.get(FR, name)
            assert a.get(RES, name) == b.get(RES, name)

    def test_warning_target(self):
        assert clock.warning_target(H, 80) == 48 * M
        assert clock.warning_target(None, 80) is None
        assert clock.warning_target(timedelta(minutes=10), 150) == timedelta(minutes=9, seconds=54)
