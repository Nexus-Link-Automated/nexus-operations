# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Business-hours arithmetic: nights, weekends, holidays, daylight saving changes, and a brute-force oracle."""

import random
from datetime import date, datetime, timedelta, timezone
from zoneinfo import ZoneInfo

import pytest

from plane.sla.calendar import (
    ALWAYS,
    Calendar,
    CalendarError,
    add_business_time,
    business_time,
    next_open,
    parse_hours,
)

UTC = timezone.utc
BERLIN = ZoneInfo("Europe/Berlin")
NEW_YORK = ZoneInfo("America/New_York")
H = timedelta(hours=1)
M = timedelta(minutes=1)


def at(*args, tz=BERLIN):
    return datetime(*args, tzinfo=tz)


def weekdays(start="09:00", end="17:00", days=range(5)):
    return [{"weekday": day, "start": start, "end": end} for day in days]


def office(tz="Europe/Berlin", holidays=(), hours=None):
    return Calendar.build(use_business_hours=True, timezone=tz, hours=hours or weekdays(), holidays=list(holidays))


@pytest.mark.unit
class TestAlwaysOpen:
    def test_counts_real_time(self):
        assert business_time(ALWAYS, at(2026, 1, 5, 10), at(2026, 1, 5, 12, 30)) == timedelta(hours=2, minutes=30)
        assert add_business_time(ALWAYS, at(2026, 1, 5, 10), 3 * H) == at(2026, 1, 5, 13)

    def test_a_day_with_the_clocks_going_forward_has_23_hours(self):
        # 24/7 counts real elapsed time, not wall-clock time.
        assert business_time(ALWAYS, at(2026, 3, 29), at(2026, 3, 30)) == 23 * H
        assert business_time(ALWAYS, at(2026, 10, 25), at(2026, 10, 26)) == 25 * H

    def test_empty_and_reversed_ranges(self):
        assert business_time(ALWAYS, at(2026, 1, 5, 12), at(2026, 1, 5, 10)) == timedelta(0)
        assert add_business_time(ALWAYS, at(2026, 1, 5, 12), timedelta(0)) == at(2026, 1, 5, 12)

    def test_naive_datetimes_are_refused(self):
        with pytest.raises(ValueError):
            business_time(ALWAYS, datetime(2026, 1, 5), datetime(2026, 1, 6))


@pytest.mark.unit
class TestBusinessHours:
    # 2026-01-05 is a Monday.
    def test_within_a_day(self):
        assert business_time(office(), at(2026, 1, 5, 10), at(2026, 1, 5, 12)) == 2 * H

    def test_spanning_a_night(self):
        assert business_time(office(), at(2026, 1, 5, 16), at(2026, 1, 6, 10)) == 2 * H

    def test_spanning_a_weekend(self):
        assert business_time(office(), at(2026, 1, 9, 16), at(2026, 1, 12, 10)) == 2 * H

    def test_starting_and_ending_in_closed_hours(self):
        assert business_time(office(), at(2026, 1, 10, 12), at(2026, 1, 12, 9, 30)) == 30 * M
        assert business_time(office(), at(2026, 1, 5, 18), at(2026, 1, 6, 8)) == timedelta(0)

    def test_a_whole_week(self):
        assert business_time(office(), at(2026, 1, 5), at(2026, 1, 12)) == 40 * H

    def test_add_over_a_night_and_a_weekend(self):
        assert add_business_time(office(), at(2026, 1, 5, 16, 30), H) == at(2026, 1, 6, 9, 30)
        assert add_business_time(office(), at(2026, 1, 9, 16, 30), H) == at(2026, 1, 12, 9, 30)

    def test_add_from_closed_hours_starts_at_the_next_opening(self):
        assert add_business_time(office(), at(2026, 1, 11, 20), 30 * M) == at(2026, 1, 12, 9, 30)

    def test_add_that_exactly_fills_a_day_ends_at_closing(self):
        assert add_business_time(office(), at(2026, 1, 5, 9), 8 * H) == at(2026, 1, 5, 17)

    def test_add_several_days(self):
        # 20 business hours from Monday 09:00 is Wednesday 13:00.
        assert add_business_time(office(), at(2026, 1, 5, 9), 20 * H) == at(2026, 1, 7, 13)

    def test_split_days(self):
        lunch = office(hours=weekdays("09:00", "12:00") + weekdays("13:00", "17:00"))
        assert business_time(lunch, at(2026, 1, 5, 11), at(2026, 1, 5, 14)) == 2 * H
        assert add_business_time(lunch, at(2026, 1, 5, 11, 30), H) == at(2026, 1, 5, 13, 30)

    def test_until_midnight(self):
        late = office(hours=[{"weekday": 0, "start": "20:00", "end": "24:00"}])
        assert business_time(late, at(2026, 1, 5, 19), at(2026, 1, 6, 1)) == 4 * H
        assert add_business_time(late, at(2026, 1, 5, 23), 2 * H) == at(2026, 1, 12, 21)

    def test_another_time_zone(self):
        tokyo = office(tz="Asia/Tokyo")
        # 09:00-17:00 Tokyo is 00:00-08:00 UTC.
        assert business_time(tokyo, at(2026, 1, 5, 0, tz=UTC), at(2026, 1, 5, 12, tz=UTC)) == 8 * H
        assert add_business_time(tokyo, at(2026, 1, 4, 23, tz=UTC), H) == at(2026, 1, 5, 1, tz=UTC)

    def test_next_open(self):
        assert next_open(office(), at(2026, 1, 10, 12)) == at(2026, 1, 12, 9)
        assert next_open(office(), at(2026, 1, 5, 10)) == at(2026, 1, 5, 10)
        assert next_open(ALWAYS, at(2026, 1, 10, 12)) == at(2026, 1, 10, 12)


@pytest.mark.unit
class TestHolidays:
    def test_a_holiday_is_closed(self):
        # Thursday and Friday off: Wednesday 16:00 + 2h is Monday 10:00.
        calendar = office(holidays=["2026-12-24", "2026-12-25"])
        assert add_business_time(calendar, at(2026, 12, 23, 16), 2 * H) == at(2026, 12, 28, 10)
        assert business_time(calendar, at(2026, 12, 23, 16), at(2026, 12, 28, 10)) == 2 * H

    def test_holidays_are_local_dates(self):
        # New Year's Day in Tokyo starts at 15:00 UTC the day before.
        calendar = office(tz="Asia/Tokyo", holidays=["2027-01-01"], hours=weekdays("00:00", "24:00"))
        assert business_time(calendar, at(2026, 12, 31, 14, tz=UTC), at(2026, 12, 31, 16, tz=UTC)) == H


@pytest.mark.unit
class TestDaylightSaving:
    def test_office_hours_across_the_spring_change(self):
        # Friday 16:00 CET to Monday 10:00 CEST: two business hours although the wall clock moved.
        assert business_time(office(), at(2026, 3, 27, 16), at(2026, 3, 30, 10)) == 2 * H
        assert add_business_time(office(), at(2026, 3, 27, 16, 30), H) == at(2026, 3, 30, 9, 30)
        assert add_business_time(office(), at(2026, 3, 27, 16, 30), H) == at(2026, 3, 30, 7, 30, tz=UTC)

    def test_office_hours_across_the_autumn_change(self):
        assert business_time(office(), at(2026, 10, 23, 16), at(2026, 10, 26, 10)) == 2 * H
        assert add_business_time(office(), at(2026, 10, 23, 16, 30), H) == at(2026, 10, 26, 8, 30, tz=UTC)

    def test_hours_spanning_the_gap_are_shorter(self):
        nightly = office(hours=weekdays("01:00", "04:00", range(7)))
        assert business_time(nightly, at(2026, 3, 29), at(2026, 3, 30)) == 2 * H
        assert business_time(nightly, at(2026, 3, 28), at(2026, 3, 29)) == 3 * H

    def test_hours_spanning_the_repeat_are_longer(self):
        nightly = office(hours=weekdays("01:00", "04:00", range(7)))
        assert business_time(nightly, at(2026, 10, 25), at(2026, 10, 26)) == 4 * H

    def test_a_time_inside_the_gap_moves_forward(self):
        sunday = office(hours=[{"weekday": 6, "start": "02:30", "end": "05:00"}])
        # 02:30 does not exist on 2026-03-29 in Berlin; it counts as 03:30 CEST (01:30 UTC).
        assert sunday.intervals(date(2026, 3, 29)) == [(at(2026, 3, 29, 1, 30, tz=UTC), at(2026, 3, 29, 3, tz=UTC))]

    def test_new_york(self):
        calendar = office(tz="America/New_York")
        # 2026-03-08 the clocks go forward in New York; Friday 16:00 EST + 2h is Monday 10:00 EDT.
        assert add_business_time(calendar, at(2026, 3, 6, 16, tz=NEW_YORK), 2 * H) == at(2026, 3, 9, 10, tz=NEW_YORK)
        assert add_business_time(calendar, at(2026, 3, 6, 16, tz=NEW_YORK), 2 * H) == at(2026, 3, 9, 14, tz=UTC)


def _oracle(calendar, start, end):
    """Count the minutes in [start, end) whose local time is open, one by one."""
    total = 0
    cursor = start
    while cursor < end:
        local = cursor.astimezone(calendar.tz)
        if local.date() not in calendar.holidays:
            minute = local.hour * 60 + local.minute
            if any(open_ <= minute < close for open_, close in calendar.week[local.weekday()]):
                total += 1
        cursor += M
    return total * M


@pytest.mark.unit
class TestAgainstAnOracle:
    @pytest.mark.parametrize("seed", range(4))
    def test_random_ranges_across_a_dst_change(self, seed):
        rng = random.Random(seed)
        calendar = office(
            holidays=["2026-03-31"],
            hours=weekdays("08:30", "12:00")
            + weekdays("13:00", "18:15")
            + [{"weekday": 6, "start": "01:00", "end": "05:00"}],
        )
        base = at(2026, 3, 25, tz=UTC)
        for _ in range(15):
            start = base + rng.randrange(0, 9 * 24 * 60) * M
            end = start + rng.randrange(0, 3 * 24 * 60) * M
            expected = _oracle(calendar, start, end)
            assert business_time(calendar, start, end) == expected, (start, end)
            if expected > timedelta(0):
                # Adding the open time back lands where it ends, or earlier if it ends in closed hours.
                due = add_business_time(calendar, start, expected)
                assert due <= end and business_time(calendar, start, due) == expected

    def test_add_then_measure_is_the_identity(self):
        rng = random.Random(7)
        calendar = office(tz="America/New_York", holidays=["2026-11-26"])
        for _ in range(200):
            start = at(2026, 10, 20, tz=UTC) + timedelta(seconds=rng.randrange(0, 40 * 86400))
            amount = timedelta(seconds=rng.randrange(1, 60 * 3600))
            due = add_business_time(calendar, start, amount)
            assert business_time(calendar, start, due) == amount


@pytest.mark.unit
class TestParsing:
    def test_overlapping_intervals_merge(self):
        week = parse_hours(
            [
                {"weekday": 0, "start": "09:00", "end": "12:00"},
                {"weekday": 0, "start": "11:00", "end": "14:00"},
                {"weekday": 0, "start": "14:00", "end": "15:00"},
            ]
        )
        assert week[0] == ((540, 900),)

    @pytest.mark.parametrize(
        "hours",
        [
            [{"weekday": 7, "start": "09:00", "end": "17:00"}],
            [{"weekday": True, "start": "09:00", "end": "17:00"}],
            [{"weekday": 0, "start": "17:00", "end": "09:00"}],
            [{"weekday": 0, "start": "9:00", "end": "17:00"}],
            [{"weekday": 0, "start": "09:00", "end": "24:30"}],
            [{"weekday": 0, "start": "09:00"}],
            ["monday"],
            "09:00-17:00",
        ],
    )
    def test_bad_hours(self, hours):
        with pytest.raises(CalendarError):
            parse_hours(hours)

    def test_business_hours_need_an_interval(self):
        with pytest.raises(CalendarError):
            Calendar.build(use_business_hours=True, timezone="UTC", hours=[])

    @pytest.mark.parametrize("holidays", [["2026-13-01"], ["tomorrow"], [20261225], "2026-12-25", ["2026-1-1"]])
    def test_bad_holidays(self, holidays):
        with pytest.raises(CalendarError):
            Calendar.build(use_business_hours=True, timezone="UTC", hours=weekdays(), holidays=holidays)

    def test_unknown_time_zone(self):
        with pytest.raises(CalendarError):
            Calendar.build(use_business_hours=True, timezone="Mars/Olympus", hours=weekdays())

    def test_24_7_ignores_hours(self):
        assert Calendar.build(use_business_hours=False, timezone="Nowhere", hours="x") is ALWAYS
