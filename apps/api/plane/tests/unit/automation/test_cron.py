# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Cron parsing and the next fire time, in time zones and across daylight saving changes."""

from datetime import datetime, timezone

import pytest

from plane.automation import cron

UTC = timezone.utc


def at(*args, tz=UTC):
    return datetime(*args, tzinfo=tz)


@pytest.mark.unit
class TestParse:
    @pytest.mark.parametrize(
        "expression",
        ["* * * * *", "*/15 9-17 * * 1-5", "0 0 1 jan,jul *", "30 6 * * sun", "0 12 29 2 *", "@daily", "5/10 * * * *"],
    )
    def test_valid(self, expression):
        cron.parse(expression)

    @pytest.mark.parametrize(
        "expression",
        [
            "",
            "* * * *",
            "60 * * * *",
            "* 24 * * *",
            "* * 0 * *",
            "* * * 13 *",
            "* * * * 8",
            "5-1 * * * *",
            "*/0 * * * *",
            "a * * * *",
            "0 0 31 2 *",
            "@often",
            "1,,2 * * * *",
        ],
    )
    def test_invalid(self, expression):
        with pytest.raises(cron.CronError):
            cron.parse(expression)

    def test_sunday_is_0_and_7(self):
        assert cron.parse("0 0 * * 7").weekdays == cron.parse("0 0 * * 0").weekdays == frozenset({0})

    def test_timezones(self):
        cron.validate_timezone("Europe/Berlin")
        cron.validate_timezone("UTC")
        for bad in ("Mars/Base", "", "../etc/passwd"):
            with pytest.raises(cron.CronError):
                cron.validate_timezone(bad)


@pytest.mark.unit
class TestNextFire:
    def test_every_minute(self):
        assert cron.next_fire("* * * * *", "UTC", at(2026, 1, 1, 10, 0, 30)) == at(2026, 1, 1, 10, 1)

    def test_strictly_after(self):
        assert cron.next_fire("0 9 * * *", "UTC", at(2026, 1, 1, 9, 0)) == at(2026, 1, 2, 9, 0)

    def test_local_time_in_zone(self):
        # 09:00 in Berlin is 08:00 UTC in winter and 07:00 UTC in summer.
        assert cron.next_fire("0 9 * * *", "Europe/Berlin", at(2026, 1, 10, 0, 0)) == at(2026, 1, 10, 8, 0)
        assert cron.next_fire("0 9 * * *", "Europe/Berlin", at(2026, 7, 10, 0, 0)) == at(2026, 7, 10, 7, 0)

    def test_weekdays(self):
        # 2026-01-03 is a Saturday: next weekday 09:00 is Monday the 5th.
        assert cron.next_fire("0 9 * * 1-5", "UTC", at(2026, 1, 3, 12, 0)) == at(2026, 1, 5, 9, 0)

    def test_day_of_month_or_weekday(self):
        # Both restricted: the 1st or a Monday, whichever is first. 2026-01-02 is a Friday.
        assert cron.next_fire("0 0 1 * mon", "UTC", at(2026, 1, 2, 0, 0)) == at(2026, 1, 5, 0, 0)

    def test_leap_day(self):
        assert cron.next_fire("0 12 29 2 *", "UTC", at(2026, 3, 1)) == at(2028, 2, 29, 12, 0)

    def test_spring_forward_gap_fires_once_after_the_gap(self):
        # New York skips 02:00-02:59 on 2026-03-08 (EST -> EDT, at 07:00 UTC).
        zone = "America/New_York"
        first = cron.next_fire("30 2 * * *", zone, at(2026, 3, 8, 5, 0))
        assert first == at(2026, 3, 8, 7, 0)  # 03:00 EDT, right after the gap
        assert cron.next_fire("30 2 * * *", zone, first) == at(2026, 3, 9, 6, 30)  # 02:30 EDT next day
        # Several skipped times still fire only once.
        fired = cron.next_fire("*/15 2 * * *", zone, at(2026, 3, 8, 6, 59))
        assert fired == at(2026, 3, 8, 7, 0)
        assert cron.next_fire("*/15 2 * * *", zone, fired) == at(2026, 3, 9, 6, 0)

    def test_fall_back_repeated_hour_fires_once(self):
        # New York repeats 01:00-01:59 on 2026-11-01 (EDT -> EST at 06:00 UTC).
        zone = "America/New_York"
        first = cron.next_fire("30 1 * * *", zone, at(2026, 11, 1, 4, 0))
        assert first == at(2026, 11, 1, 5, 30)  # the first 01:30, EDT
        assert cron.next_fire("30 1 * * *", zone, first) == at(2026, 11, 2, 6, 30)  # not again at 06:30 UTC

    def test_after_inside_repeated_hour(self):
        zone = "America/New_York"
        # 06:10 UTC is the second 01:10; 01:30 has already happened (first pass), so next is 02:30 EST.
        assert cron.next_fire("30 * * * *", zone, at(2026, 11, 1, 6, 10)) == at(2026, 11, 1, 7, 30)

    def test_naive_after_is_refused(self):
        with pytest.raises(ValueError):
            cron.next_fire("* * * * *", "UTC", datetime(2026, 1, 1))
