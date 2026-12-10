# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Business-hours arithmetic: how much open time lies between two instants, and when a given amount of open time
has passed after an instant.

A calendar is either always open (24/7), or open in weekly local-time intervals in an IANA time zone, closed on its
holidays (local dates). All instants in and out are aware datetimes; open intervals are built per local day and
converted to UTC, so daylight saving changes are handled by the zone's rules:

- A day whose clocks go forward has less open time when its hours span the gap (02:00-04:00 on the spring-forward
  day in Berlin is one hour). A local time inside the gap is moved forward by the gap, as clocks are (02:30 counts
  as 03:30).
- A day whose clocks go back has more (01:00-04:00 on the fall-back day is four hours). A repeated local time is
  taken at its first occurrence.

Weekdays are 0 (Monday) to 6 (Sunday); times are `HH:MM`, and an interval may end at `24:00`.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from datetime import date, datetime, time, timedelta
from datetime import timezone as dt_timezone
from functools import lru_cache
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

__all__ = [
    "ALWAYS",
    "Calendar",
    "CalendarError",
    "MAX_HOLIDAYS",
    "add_business_time",
    "business_time",
    "parse_hours",
]

UTC = dt_timezone.utc
ZERO = timedelta(0)
MAX_HOLIDAYS = 400
MAX_INTERVALS_PER_DAY = 6
# How far `add_business_time` looks before giving up (a calendar that is never open is refused when it is saved).
_HORIZON_DAYS = 3700
_TIME = re.compile(r"^([01]\d|2[0-4]):([0-5]\d)$")


class CalendarError(ValueError):
    pass


def _minutes(text: str, where: str) -> int:
    match = _TIME.match(text or "") if isinstance(text, str) else None
    if not match:
        raise CalendarError(f"{where}: give a time as HH:MM (00:00 to 24:00).")
    value = int(match.group(1)) * 60 + int(match.group(2))
    if value > 24 * 60:
        raise CalendarError(f"{where}: give a time as HH:MM (00:00 to 24:00).")
    return value


def parse_hours(hours) -> tuple[tuple[tuple[int, int], ...], ...]:
    """`[{"weekday": 0, "start": "09:00", "end": "17:00"}, ...]` as seven sorted tuples of (start, end) minutes, with
    touching or overlapping intervals of a day merged. Raises CalendarError when an entry is malformed."""
    if not isinstance(hours, list):
        raise CalendarError("Business hours must be a list.")
    days: list[list[tuple[int, int]]] = [[] for _ in range(7)]
    for index, entry in enumerate(hours):
        where = f"business_hours[{index}]"
        if not isinstance(entry, dict):
            raise CalendarError(f"{where}: each entry is an object with weekday, start and end.")
        weekday = entry.get("weekday")
        if not isinstance(weekday, int) or isinstance(weekday, bool) or not 0 <= weekday <= 6:
            raise CalendarError(f"{where}.weekday: give 0 (Monday) to 6 (Sunday).")
        start = _minutes(entry.get("start"), f"{where}.start")
        end = _minutes(entry.get("end"), f"{where}.end")
        if end <= start:
            raise CalendarError(f"{where}: the end must be after the start.")
        days[weekday].append((start, end))
    week = []
    for weekday, intervals in enumerate(days):
        merged: list[list[int]] = []
        for start, end in sorted(intervals):
            if merged and start <= merged[-1][1]:
                merged[-1][1] = max(merged[-1][1], end)
            else:
                merged.append([start, end])
        if len(merged) > MAX_INTERVALS_PER_DAY:
            raise CalendarError(f"business_hours: at most {MAX_INTERVALS_PER_DAY} intervals per day.")
        week.append(tuple((start, end) for start, end in merged))
    return tuple(week)


def parse_holidays(holidays) -> frozenset[date]:
    if not isinstance(holidays, list):
        raise CalendarError("Holidays must be a list of dates.")
    if len(holidays) > MAX_HOLIDAYS:
        raise CalendarError(f"At most {MAX_HOLIDAYS} holidays.")
    days = set()
    for index, value in enumerate(holidays):
        try:
            if not isinstance(value, str) or len(value) != 10:
                raise ValueError(value)
            days.add(date.fromisoformat(value))
        except ValueError:
            raise CalendarError(f"holidays[{index}]: give a date as YYYY-MM-DD.")
    return frozenset(days)


def zone(name: str) -> ZoneInfo:
    try:
        return ZoneInfo(name)
    except (ZoneInfoNotFoundError, ValueError, TypeError):
        raise CalendarError(f"Unknown time zone '{name}'.")


@dataclass(frozen=True)
class Calendar:
    """Open time. `tz` is None for 24/7."""

    tz: ZoneInfo | None = None
    week: tuple = field(default_factory=lambda: tuple(() for _ in range(7)))
    holidays: frozenset = frozenset()

    @property
    def always_open(self) -> bool:
        return self.tz is None

    @classmethod
    def build(cls, *, use_business_hours: bool, timezone: str = "UTC", hours=None, holidays=None) -> Calendar:
        if not use_business_hours:
            return ALWAYS
        week = parse_hours(hours or [])
        if not any(week):
            raise CalendarError("business_hours: give at least one open interval, or use 24/7.")
        return cls(tz=zone(timezone or "UTC"), week=week, holidays=parse_holidays(holidays or []))

    def intervals(self, day: date) -> list[tuple[datetime, datetime]]:
        """The open intervals of a local day, in UTC."""
        return list(_day_intervals(self, day))

    def local_day(self, instant: datetime) -> date:
        return instant.astimezone(self.tz).date()


ALWAYS = Calendar()


def _wall(day: date, minutes: int, tz: ZoneInfo) -> datetime:
    if minutes >= 24 * 60:
        day, minutes = day + timedelta(days=1), minutes - 24 * 60
    local = datetime.combine(day, time(minutes // 60, minutes % 60), tzinfo=tz)
    # fold=0: a repeated time is its first occurrence; a time in a gap comes out shifted forward by the gap.
    return local.astimezone(UTC)


@lru_cache(maxsize=4096)
def _day_intervals(calendar: Calendar, day: date) -> tuple[tuple[datetime, datetime], ...]:
    if day in calendar.holidays:
        return ()
    converted = []
    for start, end in calendar.week[day.weekday()]:
        start_at, end_at = _wall(day, start, calendar.tz), _wall(day, end, calendar.tz)
        if end_at > start_at:
            converted.append((start_at, end_at))
    # A time in a spring-forward gap moves forward by the gap, so on that day an interval ending in the gap
    # (01:00-02:30 in Berlin ends at 03:30 summer time) can reach past the start of the next one (03:00-05:00), or
    # even start after it: sort and merge, or that time would be counted twice.
    result: list[list[datetime]] = []
    for start_at, end_at in sorted(converted):
        if result and start_at <= result[-1][1]:
            result[-1][1] = max(result[-1][1], end_at)
        else:
            result.append([start_at, end_at])
    return tuple((start_at, end_at) for start_at, end_at in result)


def _aware(instant: datetime) -> datetime:
    if instant.tzinfo is None:
        raise ValueError("Use aware datetimes.")
    return instant.astimezone(UTC)


def business_time(calendar: Calendar, start: datetime, end: datetime) -> timedelta:
    """Open time in [start, end)."""
    start, end = _aware(start), _aware(end)
    if end <= start:
        return ZERO
    if calendar.always_open:
        return end - start
    total = ZERO
    # A local day's open intervals can reach into the next UTC day (and the day before, east of UTC): pad by one.
    day = calendar.local_day(start) - timedelta(days=1)
    last = calendar.local_day(end) + timedelta(days=1)
    while day <= last:
        for open_at, close_at in _day_intervals(calendar, day):
            low, high = max(open_at, start), min(close_at, end)
            if high > low:
                total += high - low
        day += timedelta(days=1)
    return total


def add_business_time(calendar: Calendar, start: datetime, amount: timedelta) -> datetime | None:
    """The instant at which `amount` of open time has passed since `start`; None if the calendar is not open again
    within about ten years. An amount of zero (or less) is `start` itself."""
    start = _aware(start)
    if amount <= ZERO:
        return start
    if calendar.always_open:
        return start + amount
    remaining = amount
    day = calendar.local_day(start) - timedelta(days=1)
    for _ in range(_HORIZON_DAYS):
        for open_at, close_at in _day_intervals(calendar, day):
            if close_at <= start:
                continue
            low = max(open_at, start)
            available = close_at - low
            if available >= remaining:
                return low + remaining
            remaining -= available
        day += timedelta(days=1)
    return None


def next_open(calendar: Calendar, instant: datetime) -> datetime | None:
    """`instant` if the calendar is open then, else when it next opens."""
    instant = _aware(instant)
    if calendar.always_open:
        return instant
    day = calendar.local_day(instant) - timedelta(days=1)
    for _ in range(_HORIZON_DAYS):
        for open_at, close_at in _day_intervals(calendar, day):
            if close_at > instant:
                return max(open_at, instant)
        day += timedelta(days=1)
    return None
