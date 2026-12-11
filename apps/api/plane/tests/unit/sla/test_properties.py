# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Property checks of the business-hours arithmetic and the clocks against brute-force minute-by-minute oracles,
over seeded random calendars (time zones with DST changes, half-hour and 45-minute offsets, midnight changes,
holidays, several intervals a day) and random event sequences (pauses, closing, reopening, responses, archiving,
beat checks in between).

The wall-clock oracle asks, for each UTC minute, whether the local time falls in an open interval of its local day.
It is used when no interval boundary in the range falls in a DST gap or repeat; there the documented rule applies
(a time in a gap is moved forward by the gap, a repeated time is its first occurrence) and the union oracle checks
that no open time is counted twice.
"""

import random
from datetime import datetime, time, timedelta, timezone
from zoneinfo import ZoneInfo

import pytest

from plane.sla import calendar as cal
from plane.sla import clock
from plane.sla.models import Metric, SLATimer

UTC = timezone.utc
MIN = timedelta(minutes=1)
FR, RES = Metric.FIRST_RESPONSE, Metric.RESOLUTION
ZONES = [
    "Europe/Berlin",
    "America/New_York",
    "Australia/Lord_Howe",  # 30-minute DST change
    "America/Santiago",  # changes at midnight
    "America/Havana",  # changes at midnight
    "Asia/Kolkata",
    "Pacific/Chatham",  # +12:45 / +13:45
    "America/St_Johns",
    "Africa/Casablanca",
    "Pacific/Auckland",
    "UTC",
]


def _transitions(tz, year):
    found, instant = [], datetime(year, 1, 1, tzinfo=UTC)
    offset = instant.astimezone(tz).utcoffset()
    while instant.year == year:
        later = instant + timedelta(hours=6)
        if later.astimezone(tz).utcoffset() != offset:
            low = instant
            while (low + MIN).astimezone(tz).utcoffset() == offset:
                low += MIN
            found.append(low + MIN)
            offset = later.astimezone(tz).utcoffset()
        instant = later
    return found


def _hours(rng):
    if rng.random() < 0.15:
        return [{"weekday": day, "start": "00:00", "end": "24:00"} for day in range(7) if rng.random() < 0.8] or [
            {"weekday": 0, "start": "00:00", "end": "24:00"}
        ]
    hours = []
    for weekday in range(7):
        if rng.random() < 0.3:
            continue
        count = rng.choice([1, 1, 2, 3])
        points = sorted(rng.sample(range(0, 24 * 4 + 1), 2 * count))
        for index in range(count):
            start, end = points[2 * index] * 15, points[2 * index + 1] * 15
            hours.append(
                {
                    "weekday": weekday,
                    "start": f"{start // 60:02d}:{start % 60:02d}",
                    "end": f"{end // 60:02d}:{end % 60:02d}",
                }
            )
    return hours or [{"weekday": 2, "start": "09:00", "end": "17:00"}]


def _calendar(rng):
    """A random calendar and a start instant, most often a few days before one of its zone's DST changes."""
    name = rng.choice(ZONES)
    tz = ZoneInfo(name)
    year = rng.choice([2025, 2026])
    changes = _transitions(tz, year)
    center = (
        rng.choice(changes)
        if changes and rng.random() < 0.8
        else datetime(year, rng.randint(1, 12), rng.randint(1, 28), tzinfo=UTC)
    )
    start = center - timedelta(minutes=rng.randint(0, 4 * 24 * 60))
    local = start.astimezone(tz).date()
    holidays = [(local + timedelta(days=rng.randint(-1, 8))).isoformat() for _ in range(rng.choice([0, 0, 1, 3]))]
    calendar = cal.Calendar.build(use_business_hours=True, timezone=name, hours=_hours(rng), holidays=holidays)
    return tz, calendar, start


def _wall_open(calendar, tz, instant) -> bool:
    local = instant.astimezone(tz)
    if local.date() in calendar.holidays:
        return False
    minute = local.hour * 60 + local.minute
    return any(start <= minute < end for start, end in calendar.week[local.weekday()])


def _ambiguous(tz, day, minutes) -> bool:
    if minutes >= 24 * 60:
        day, minutes = day + timedelta(days=1), minutes - 24 * 60
    naive = datetime.combine(day, time(minutes // 60, minutes % 60))
    return naive.replace(tzinfo=tz, fold=0).utcoffset() != naive.replace(tzinfo=tz, fold=1).utcoffset()


def _boundary_in_a_change(calendar, tz, start, end) -> bool:
    day = start.astimezone(tz).date() - timedelta(days=1)
    while day <= end.astimezone(tz).date() + timedelta(days=1):
        for low, high in calendar.week[day.weekday()]:
            if _ambiguous(tz, day, low) or _ambiguous(tz, day, high):
                return True
        day += timedelta(days=1)
    return False


def _intervals(calendar, start, end):
    day, found = calendar.local_day(start) - timedelta(days=2), []
    while day <= calendar.local_day(end) + timedelta(days=2):
        found += list(cal._day_intervals(calendar, day))
        day += timedelta(days=1)
    return sorted(found)


@pytest.mark.unit
class TestCalendarProperties:
    @pytest.mark.parametrize("seed", range(6))
    def test_against_minute_oracles(self, seed):
        rng = random.Random(seed)
        wall_checked = 0
        for _ in range(25):
            tz, calendar, start = _calendar(rng)
            end = start + timedelta(minutes=rng.randint(0, 6 * 24 * 60))
            measured = cal.business_time(calendar, start, end)
            intervals = _intervals(calendar, start, end)
            # Never two open intervals over the same instant (no time counted twice).
            for (_low, high), (next_low, _high) in zip(intervals, intervals[1:]):
                assert next_low >= high, (calendar, intervals)
            union = sum(
                (min(high, end) - max(low, start) for low, high in intervals if high > start and low < end),
                timedelta(0),
            )
            assert measured == union
            if not _boundary_in_a_change(calendar, tz, start, end):
                wall_checked += 1
                minutes, instant = 0, start
                while instant < end:
                    minutes += _wall_open(calendar, tz, instant)
                    instant += MIN
                assert measured == minutes * MIN, (calendar, start, end)
            amount = timedelta(minutes=rng.randint(0, 3 * 24 * 60))
            reached = cal.add_business_time(calendar, start, amount)
            assert reached is not None
            assert cal.business_time(calendar, start, reached) == amount
            if amount:
                # The earliest such instant.
                assert cal.business_time(calendar, start, reached - MIN) < amount
        assert wall_checked >= 15

    def test_an_interval_ending_in_the_spring_gap_does_not_count_twice(self):
        # On 29 March 2026 Berlin skips 02:00-03:00. 01:00-02:30 ends at 03:30 summer time, past 03:00 where the
        # next interval starts: 01:00-02:00 winter time and 03:00-05:00 summer time are three hours, not 3.5.
        calendar = cal.Calendar.build(
            use_business_hours=True,
            timezone="Europe/Berlin",
            hours=[{"weekday": 6, "start": "01:00", "end": "02:30"}, {"weekday": 6, "start": "03:00", "end": "05:00"}],
        )
        start, end = datetime(2026, 3, 28, 22, tzinfo=UTC), datetime(2026, 3, 29, 6, tzinfo=UTC)
        assert cal.business_time(calendar, start, end) == timedelta(hours=3)
        assert cal.add_business_time(calendar, start, timedelta(hours=3)) == datetime(2026, 3, 29, 3, tzinfo=UTC)

    def test_an_interval_starting_in_the_gap_after_another(self):
        # 02:30-02:45 (03:30-03:45 summer time) lies inside 03:00-04:00: one hour in all.
        calendar = cal.Calendar.build(
            use_business_hours=True,
            timezone="Europe/Berlin",
            hours=[{"weekday": 6, "start": "02:30", "end": "02:45"}, {"weekday": 6, "start": "03:00", "end": "04:00"}],
        )
        start, end = datetime(2026, 3, 28, 22, tzinfo=UTC), datetime(2026, 3, 29, 6, tzinfo=UTC)
        assert cal.business_time(calendar, start, end) == timedelta(hours=1)


# --------------------------------------------------------------------------- clocks


def _simulate(calendar_open, start, events, now, targets, percent):
    """Minute by minute: each clock gains a minute when the timer runs (not paused, not closed, not stopped) and the
    calendar is open; a crossing is the first minute the clock runs having already reached its threshold."""
    state = {"paused": False, "closed": False, "archived": False}
    result = {
        metric: {"elapsed": 0, "stopped_at": None, "warned_at": None, "breached_at": None} for metric in (FR, RES)
    }
    warn = {metric: targets[metric] * percent // 100 if targets[metric] is not None else None for metric in (FR, RES)}

    def apply(kind, at):
        if kind == "response":
            if result[FR]["stopped_at"] is None:
                result[FR]["stopped_at"] = at
            return
        if kind == "archive":
            state["archived"] = True
        closed = kind in ("closed", "archive") or state["archived"]
        if closed and not state["closed"]:
            state["closed"] = True
            result[RES]["stopped_at"] = at
            if result[FR]["stopped_at"] is None:
                result[FR]["stopped_at"] = at
        elif not closed and state["closed"]:
            state["closed"] = False
            result[RES]["stopped_at"] = None
        state["paused"] = kind == "paused" and not state["closed"]

    pending = list(events)
    instant = start
    while instant < now:
        while pending and pending[0][0] <= instant:
            at, kind = pending.pop(0)
            apply(kind, at)
        running = not state["paused"] and not state["closed"]
        for metric in (FR, RES):
            item = result[metric]
            if not running or item["stopped_at"] is not None or targets[metric] is None:
                continue
            if item["warned_at"] is None and item["elapsed"] >= warn[metric]:
                item["warned_at"] = instant
            if item["breached_at"] is None and item["elapsed"] >= targets[metric]:
                item["breached_at"] = instant
            if calendar_open(instant):
                item["elapsed"] += 1
        instant += MIN
    return result


def _incremental(calendar, start, events, now, targets, percent, checks):
    timer = SLATimer(started_at=start, checkpoint_at=start, policy_id=None)
    clock.reset(timer, start, {m: timedelta(minutes=v) if v is not None else None for m, v in targets.items()})
    clock.project(timer, calendar, percent)
    order = {"response": 1, "archive": 2, "check": 3}
    steps = [(at, order.get(kind, 0), index, kind) for index, (at, kind) in enumerate(events)]
    steps += [(at, 3, 0, "check") for at in checks]
    for at, _order, _index, kind in sorted(steps):
        if kind == "check":  # the beat task: advance to now, project
            clock.advance(timer, at, calendar)
        elif kind == "response":
            clock.apply_response(timer, at, calendar)
        elif kind == "archive":
            clock.apply_archive(timer, at, calendar)
        else:
            clock.apply_state(timer, at, closed=kind == "closed", paused=kind == "paused", calendar=calendar)
        clock.project(timer, calendar, percent)
    clock.advance(timer, now, calendar)
    clock.project(timer, calendar, percent)
    return timer


@pytest.mark.unit
class TestClockProperties:
    @pytest.mark.parametrize("seed", range(6))
    def test_against_a_minute_simulation(self, seed):
        rng = random.Random(1000 + seed)
        checked = 0
        while checked < 25:
            if rng.random() < 0.2:
                calendar, start = cal.ALWAYS, datetime(2026, 3, rng.randint(1, 28), rng.randint(0, 23), tzinfo=UTC)

                def is_open(_instant):
                    return True
            else:
                tz, calendar, start = _calendar(rng)
                start = start.replace(second=0, microsecond=0)
                if _boundary_in_a_change(calendar, tz, start, start + timedelta(days=7)):
                    continue

                def is_open(instant, calendar=calendar, tz=tz):
                    return _wall_open(calendar, tz, instant)

            horizon = rng.randint(60, 4 * 24 * 60)
            now = start + timedelta(minutes=horizon)
            targets = {FR: rng.choice([None, 20, 40, 60, 120]), RES: rng.choice([None, 60, 240, 480, 960])}
            if targets[FR] is None and targets[RES] is None:
                targets[RES] = 120
            percent = rng.choice([25, 50, 75, 80, 80, 90, 95])  # targets are multiples of 20: crossings on minutes
            events, instant = [], start
            for _ in range(rng.randint(0, 8)):
                instant += timedelta(minutes=rng.randint(0, horizon // 4))
                kinds = ["open", "paused", "closed", "response"] + (["archive"] if rng.random() < 0.1 else [])
                events.append((instant, rng.choice(kinds)))
            # Also an event exactly on a projected crossing, where met/breached is decided.
            probe = _incremental(calendar, start, [], now, targets, percent, [])
            for name in ("fr_due_at", "res_due_at", "fr_warn_at", "res_warn_at"):
                value = getattr(probe, name)
                if value is not None and start < value < now and rng.random() < 0.5:
                    events.append((value, rng.choice(["paused", "closed", "response", "open"])))
            events = sorted((event for event in events if event[0] < now), key=lambda event: event[0])
            expected = _simulate(is_open, start, events, now, targets, percent)
            checks = sorted(start + timedelta(minutes=rng.randint(0, horizon)) for _ in range(rng.randint(0, 6)))
            for beat in ([], checks):
                timer = _incremental(calendar, start, events, now, targets, percent, beat)
                for metric in (FR, RES):
                    if targets[metric] is None:
                        continue
                    got = {
                        "elapsed": timer.get(metric, "elapsed"),
                        "stopped_at": timer.get(metric, "stopped_at"),
                        "warned_at": timer.get(metric, "warned_at"),
                        "breached_at": timer.get(metric, "breached_at"),
                    }
                    want = {**expected[metric], "elapsed": expected[metric]["elapsed"] * MIN}
                    assert got == want, (metric, calendar, start, now, targets, percent, events, beat)
            checked += 1
