# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Five-field cron expressions in a time zone: parsing, and the next time one fires.

Fields: minute (0-59), hour (0-23), day of month (1-31), month (1-12 or jan-dec), day of week (0-7 or sun-sat; 0 and
7 are Sunday). Each is `*`, a number or name, a range `a-b`, a step `*/n` or `a-b/n`, or a comma-separated list of
those. `@hourly`, `@daily` (`@midnight`), `@weekly`, `@monthly` and `@yearly` (`@annually`) are accepted too. As in
cron, when both day of month and day of week are restricted, a day matching either fires.

Times are wall-clock times in the rule's time zone, so `0 9 * * 1-5` is 09:00 local time all year. Around daylight
saving changes:

- a local time that does not exist (the hour skipped when clocks go forward) fires at the first minute that does,
  once, however many skipped times the expression names;
- a local time that happens twice (the hour repeated when clocks go back) fires once, the first time.
"""

from dataclasses import dataclass
from datetime import date, datetime, time, timedelta, timezone as dt_timezone
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError, available_timezones

__all__ = ["CronError", "CronSchedule", "parse", "next_fire", "validate_timezone"]

_MONTHS = {name: i for i, name in enumerate("jan feb mar apr may jun jul aug sep oct nov dec".split(), start=1)}
_DAYS = {name: i for i, name in enumerate("sun mon tue wed thu fri sat".split())}
_MACROS = {
    "@yearly": "0 0 1 1 *",
    "@annually": "0 0 1 1 *",
    "@monthly": "0 0 1 * *",
    "@weekly": "0 0 * * 0",
    "@daily": "0 0 * * *",
    "@midnight": "0 0 * * *",
    "@hourly": "0 * * * *",
}
# How far ahead to look for the next time: long enough for 29 February on a given weekday (28 years at most).
_SEARCH_YEARS = 30


class CronError(ValueError):
    pass


@dataclass(frozen=True)
class CronSchedule:
    minutes: tuple[int, ...]
    hours: tuple[int, ...]
    days: frozenset[int]
    months: frozenset[int]
    weekdays: frozenset[int]  # 0 = Sunday
    day_restricted: bool
    weekday_restricted: bool

    def matches_day(self, day: date) -> bool:
        if day.month not in self.months:
            return False
        dom = day.day in self.days
        dow = (day.isoweekday() % 7) in self.weekdays
        if self.day_restricted and self.weekday_restricted:
            return dom or dow
        return dom and dow


def _value(token: str, low: int, high: int, names: dict | None) -> int:
    token = token.strip().lower()
    if names and token in names:
        return names[token]
    if not token.isdigit():
        raise CronError(f"'{token}' is not a number{' or a name' if names else ''}.")
    value = int(token)
    if not low <= value <= high:
        raise CronError(f"{value} is out of range {low}-{high}.")
    return value


def _field(text: str, low: int, high: int, names: dict | None = None) -> tuple[set[int], bool]:
    """The values a field allows, and whether it restricts anything (is not a bare `*`)."""
    values: set[int] = set()
    restricted = text.strip() != "*"
    for part in text.split(","):
        if not part:
            raise CronError("Empty list item.")
        step = 1
        if "/" in part:
            part, step_text = part.split("/", 1)
            if not step_text.isdigit() or int(step_text) < 1:
                raise CronError(f"'{step_text}' is not a valid step.")
            step = int(step_text)
        if part == "*":
            start, end = low, high
        elif "-" in part:
            first, last = part.split("-", 1)
            start, end = _value(first, low, high, names), _value(last, low, high, names)
            if start > end:
                raise CronError(f"Range {part} runs backwards.")
        else:
            start = _value(part, low, high, names)
            # `5/15` means from 5 to the end in steps of 15, as in most crons.
            end = high if step > 1 else start
        values.update(range(start, end + 1, step))
    return values, restricted


def parse(expression: str) -> CronSchedule:
    if not isinstance(expression, str) or not expression.strip():
        raise CronError("A cron expression is required.")
    text = _MACROS.get(expression.strip().lower(), expression)
    parts = text.split()
    if len(parts) != 5:
        raise CronError("A cron expression has five fields: minute hour day-of-month month day-of-week.")
    try:
        minutes, _ = _field(parts[0], 0, 59)
        hours, _ = _field(parts[1], 0, 23)
        days, day_restricted = _field(parts[2], 1, 31)
        months, _ = _field(parts[3], 1, 12, _MONTHS)
        weekdays, weekday_restricted = _field(parts[4], 0, 7, _DAYS)
    except CronError:
        raise
    except ValueError as error:
        raise CronError(str(error)) from error
    if 7 in weekdays:
        weekdays = (weekdays - {7}) | {0}
    schedule = CronSchedule(
        minutes=tuple(sorted(minutes)),
        hours=tuple(sorted(hours)),
        days=frozenset(days),
        months=frozenset(months),
        weekdays=frozenset(weekdays),
        day_restricted=day_restricted,
        weekday_restricted=weekday_restricted,
    )
    if not weekday_restricted and not any(_possible(month, day) for month in months for day in days):
        raise CronError("That day of the month never happens in the chosen months.")
    return schedule


def _possible(month: int, day: int) -> bool:
    return day <= (29 if month == 2 else 30 if month in (4, 6, 9, 11) else 31)


def validate_timezone(name: str) -> ZoneInfo:
    if not isinstance(name, str) or not name or name not in _zone_names():
        raise CronError(f"'{name}' is not a known time zone.")
    try:
        return ZoneInfo(name)
    except (ZoneInfoNotFoundError, ValueError) as error:
        raise CronError(f"'{name}' is not a known time zone.") from error


_ZONES: set[str] | None = None


def _zone_names() -> set[str]:
    global _ZONES
    if _ZONES is None:
        _ZONES = set(available_timezones()) | {"UTC"}
    return _ZONES


def _instant(local: datetime, zone: ZoneInfo) -> datetime:
    """The UTC instant of a wall-clock time: the first one if it happens twice, the end of the gap if it never does."""
    first = local.replace(tzinfo=zone, fold=0)
    utc = first.astimezone(dt_timezone.utc)
    if utc.astimezone(zone).replace(tzinfo=None) == local:
        return utc
    # Skipped by a clock change: the first minute after it that exists.
    probe = local
    for _ in range(24 * 60):
        probe += timedelta(minutes=1)
        candidate = probe.replace(tzinfo=zone, fold=0).astimezone(dt_timezone.utc)
        if candidate.astimezone(zone).replace(tzinfo=None) == probe:
            return candidate
    return utc


def next_fire(schedule: CronSchedule | str, zone: ZoneInfo | str, after: datetime) -> datetime:
    """The first time strictly after `after` (aware) the schedule fires, in UTC."""
    if isinstance(schedule, str):
        schedule = parse(schedule)
    if isinstance(zone, str):
        zone = validate_timezone(zone)
    if after.tzinfo is None:
        raise ValueError("`after` must be timezone-aware.")
    after_utc = after.astimezone(dt_timezone.utc)
    # Start from the wall-clock minute before `after`: the hour repeated at a fall-back change maps to earlier
    # instants, which the `> after_utc` check skips.
    start_local = after_utc.astimezone(zone).replace(tzinfo=None, second=0, microsecond=0) - timedelta(hours=3)
    day = start_local.date()
    last_day = day + timedelta(days=366 * _SEARCH_YEARS)
    while day <= last_day:
        if schedule.matches_day(day):
            for hour in schedule.hours:
                for minute in schedule.minutes:
                    local = datetime.combine(day, time(hour, minute))
                    if local < start_local:
                        continue
                    instant = _instant(local, zone)
                    if instant > after_utc:
                        return instant
        day += timedelta(days=1)
    raise CronError("The schedule never fires.")
