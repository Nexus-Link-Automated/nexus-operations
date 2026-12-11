# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Recording usage, pricing it, checking caps and summing it up.

Months are calendar months in the workspace's time zone (`Workspace.timezone`): a record counts in the month its
job or turn started there, caps reset at local midnight on the 1st, and summaries group by those months.
"""

from dataclasses import dataclass
from datetime import datetime, timedelta
from decimal import ROUND_HALF_UP, Decimal
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from django.db.models import Count, Q, Sum
from django.db.models.functions import Coalesce, TruncMonth
from django.utils import timezone

from plane.usage.exceptions import UsageCapReached
from plane.usage.models import CapScope, UsageCap, UsageKind, UsagePrice, UsageRecord, UsageSource

MILLION = Decimal(1_000_000)
COST_PLACES = Decimal("0.000001")
# The largest `UsageRecord.cost_usd` holds (16 digits, 6 of them decimals). The biggest report the serializer allows,
# at the biggest price, is far above it: such a cost is clamped rather than failing the save (and with it the job's
# result or the agent's reply).
MAX_COST = Decimal("9999999999.999999")
AGENT_NAMES = {"codex": "Codex", "claude": "Claude"}
REPORT_FIELDS = ("input_tokens", "output_tokens", "cached_read_tokens", "cached_write_tokens")


# Months.


def workspace_zone(workspace) -> ZoneInfo:
    try:
        return ZoneInfo(getattr(workspace, "timezone", None) or "UTC")
    except (ZoneInfoNotFoundError, ValueError):
        return ZoneInfo("UTC")


def month_start(zone: ZoneInfo, at: datetime | None = None) -> datetime:
    """Local midnight on the 1st of the month `at` (now) falls in, as an aware datetime."""
    local = (at or timezone.now()).astimezone(zone)
    return local.replace(day=1, hour=0, minute=0, second=0, microsecond=0)


def add_months(start: datetime, months: int) -> datetime:
    """The month start `months` after (or before) `start`, a local month start; wall-clock, so DST-safe."""
    index = start.year * 12 + start.month - 1 + months
    return start.replace(year=index // 12, month=index % 12 + 1)


def next_month(start: datetime) -> datetime:
    """The 1st of the month after `start` (a local month start), at local midnight."""
    return add_months(start, 1)


def parse_month(value: str, zone: ZoneInfo) -> datetime:
    """`YYYY-MM` as the local start of that month. Raises ValueError."""
    parsed = datetime.strptime(value, "%Y-%m")
    return datetime(parsed.year, parsed.month, 1, tzinfo=zone)


def month_label(start: datetime) -> str:
    return f"{start.year:04d}-{start.month:02d}"


# Prices.


def _price(model: str) -> UsagePrice | None:
    return UsagePrice.objects.filter(model=(model or "").strip().lower()).first() if model else None


def estimate_cost(price: UsagePrice | None, input_tokens, output_tokens, cached_read_tokens, cached_write_tokens):
    """US dollars, or None when the model has no complete price. Cache reads cost the cached price when set, else
    the input price; cache writes cost the input price."""
    if price is None or not price.is_complete:
        return None
    cached_price = (
        price.cached_input_per_million if price.cached_input_per_million is not None else price.input_per_million
    )
    cached = min(cached_read_tokens, input_tokens)
    full_input = input_tokens - cached
    cost = (
        Decimal(full_input) * price.input_per_million
        + Decimal(cached) * cached_price
        + Decimal(output_tokens) * price.output_per_million
    ) / MILLION
    return min(cost, MAX_COST).quantize(COST_PLACES, rounding=ROUND_HALF_UP)


def price_record(record: UsageRecord, price: UsagePrice | None = None) -> None:
    """Set `cost_usd` from the price table (not saved). A record without tokens has no cost."""
    if not record.tokens_reported:
        record.cost_usd = None
        return
    record.cost_usd = estimate_cost(
        price if price is not None else _price(record.model),
        record.input_tokens,
        record.output_tokens,
        record.cached_read_tokens,
        record.cached_write_tokens,
    )


def price_unpriced(model: str) -> int:
    """Price the records of `model` that have tokens and no cost yet. Records already priced keep their cost."""
    price = _price(model)
    if price is None or not price.is_complete:
        return 0
    count = 0
    records = UsageRecord.objects.filter(model=price.model, tokens_reported=True, cost_usd__isnull=True)
    for record in records.iterator(chunk_size=500):
        price_record(record, price)
        record.save(update_fields=["cost_usd", "updated_at"])
        count += 1
    return count


# Recording.


def apply_report(record: UsageRecord, report: dict | None) -> None:
    """Copy a validated usage report (`UsageReportSerializer`) onto the record and price it (not saved). Counts are
    taken only when the report has them: an agent that reports none leaves `tokens_reported` false."""
    report = report or {}
    if report.get("model"):
        record.model = report["model"].strip().lower()[:120]
    if any(field in report for field in REPORT_FIELDS):
        record.tokens_reported = True
        for field in REPORT_FIELDS:
            setattr(record, field, int(report.get(field) or 0))
        record.cached_read_tokens = min(record.cached_read_tokens, record.input_tokens)
        record.cached_write_tokens = min(record.cached_write_tokens, record.input_tokens)
    if report.get("duration_ms") is not None:
        record.duration_ms = int(report["duration_ms"])
    if report.get("turns") is not None:
        record.turns = int(report["turns"])
    price_record(record)


def start_job_record(job, user) -> UsageRecord:
    """The record of a coding job, made with the job (in its transaction)."""
    return UsageRecord.objects.create(
        workspace_id=job.workspace_id,
        project_id=job.project_id,
        member=user,
        kind=UsageKind.CODING_JOB,
        source=UsageSource.CODING_JOB,
        agent=job.agent,
        agent_name=AGENT_NAMES.get(job.agent, job.agent),
        coding_job=job,
        started_at=job.created_at or timezone.now(),
    )


def _job_record(job) -> UsageRecord:
    record = UsageRecord.objects.filter(coding_job_id=job.id).first()
    if record is None:
        # A job started before usage tracking existed.
        record = start_job_record(job, job.requested_by)
    return record


def report_job_usage(job, report: dict) -> UsageRecord:
    """The machine's usage for a job it ran (with its result). Sending it again replaces it."""
    record = _job_record(job)
    apply_report(record, report)
    record.save()
    return record


def job_finished(job) -> None:
    """A job ended (`plane.coding.outcomes.apply_result`): its end time, and its duration when the machine sent
    none (from when the machine took it, else from when it was asked for)."""
    record = _job_record(job)
    record.finished_at = job.finished_at or timezone.now()
    if record.duration_ms is None:
        began = job.started_at or job.created_at
        if began:
            record.duration_ms = max(0, int((record.finished_at - began).total_seconds() * 1000))
    record.save(update_fields=["finished_at", "duration_ms", "updated_at"])


def record_agent_turn(
    *,
    workspace,
    member,
    agent,
    source: str,
    report: dict | None,
    duration_ms: int | None,
    started_at: datetime | None = None,
    report_id: str | None = None,
) -> UsageRecord:
    """One agent turn, when it ended. `agent` is the `AgentDefinition` (or None when it is gone). `report_id`, when
    the reporter sends one, makes the record unique in the workspace (`usage_record_one_per_report`)."""
    now = timezone.now()
    started = started_at or (now - timedelta(milliseconds=duration_ms or 0))
    record = UsageRecord(
        workspace=workspace,
        member=member,
        kind=UsageKind.AGENT_TURN,
        source=source,
        agent=getattr(agent, "adapter", "") or "",
        agent_name=getattr(agent, "name", "") or "",
        agent_id=getattr(agent, "id", None),
        started_at=started,
        finished_at=now,
        duration_ms=duration_ms,
        turns=1,
        report_id=report_id or None,
    )
    apply_report(record, report)
    if record.turns == 0:
        record.turns = 1
    record.save()
    return record


# Caps.


@dataclass
class Used:
    tokens: int
    cost_usd: Decimal
    coding_jobs: int


def _used(records) -> Used:
    totals = records.aggregate(
        input=Coalesce(Sum("input_tokens"), 0),
        output=Coalesce(Sum("output_tokens"), 0),
        cost=Sum("cost_usd"),
        jobs=Count("id", filter=Q(kind=UsageKind.CODING_JOB)),
    )
    return Used(
        tokens=int(totals["input"]) + int(totals["output"]),
        cost_usd=totals["cost"] or Decimal(0),
        coding_jobs=int(totals["jobs"]),
    )


def _caps(workspace, member, lock: bool) -> list[UsageCap]:
    """The caps that apply to `member`: the workspace's, and the member's own (their override, else the default)."""
    queryset = UsageCap.objects.filter(workspace=workspace).filter(
        Q(scope=CapScope.WORKSPACE, member__isnull=True)
        | Q(scope=CapScope.MEMBER, member__isnull=True)
        | Q(scope=CapScope.MEMBER, member=member)
    )
    if lock:
        # Ordered, so two starts lock the same rows in the same order.
        queryset = queryset.select_for_update().order_by("id")
    caps = list(queryset)
    override = any(cap.member_id is not None for cap in caps)
    return [cap for cap in caps if not (override and cap.scope == CapScope.MEMBER and cap.member_id is None)]


MEASURES = (
    ("tokens", "max_tokens"),
    ("cost_usd", "max_cost_usd"),
    ("coding_jobs", "max_coding_jobs"),
)


def _number(value):
    return float(value) if isinstance(value, Decimal) else value


def cap_status(workspace, member, *, lock: bool = False, now: datetime | None = None) -> list[dict]:
    """Every limit that applies to `member` this month, with what is used: `[{"scope", "cap_id", "measure",
    "limit", "used", "reached", "resets_at"}]`."""
    zone = workspace_zone(workspace)
    start = month_start(zone, now)
    end = next_month(start)
    month = UsageRecord.objects.filter(workspace=workspace, started_at__gte=start, started_at__lt=end)
    status = []
    used_by_scope: dict[str, Used] = {}
    for cap in _caps(workspace, member, lock):
        if cap.scope not in used_by_scope:
            records = month if cap.scope == CapScope.WORKSPACE else month.filter(member=member)
            used_by_scope[cap.scope] = _used(records)
        used = used_by_scope[cap.scope]
        for measure, field in MEASURES:
            limit = getattr(cap, field)
            if limit is None:
                continue
            value = getattr(used, measure)
            status.append(
                {
                    "scope": cap.scope,
                    "cap_id": str(cap.id),
                    "member": str(cap.member_id) if cap.member_id else None,
                    "measure": measure,
                    "limit": _number(limit),
                    "used": _number(value),
                    "reached": value >= limit,
                    "resets_at": end.isoformat(),
                    "timezone": str(zone),
                }
            )
    return status


MEASURE_WORDS = {"tokens": "tokens", "cost_usd": "estimated cost (USD)", "coding_jobs": "coding jobs"}


def _amount(measure: str, value) -> str:
    if measure == "cost_usd":
        return f"${float(value):,.2f}"
    return f"{int(value):,}"


def check_caps(workspace, member, kind: str, *, lock: bool = False, now: datetime | None = None) -> None:
    """Refuse to start a coding job or an agent turn when a cap that applies is reached. `lock`, inside the start's
    transaction, holds the cap rows until it commits, so two starts at the cap cannot both pass (a job's record is
    made in that transaction). Job counts apply to coding jobs only."""
    for entry in cap_status(workspace, member, lock=lock, now=now):
        if not entry["reached"] or (entry["measure"] == "coding_jobs" and kind != UsageKind.CODING_JOB):
            continue
        whose = "This workspace's" if entry["scope"] == CapScope.WORKSPACE else "Your"
        resets = datetime.fromisoformat(entry["resets_at"])
        raise UsageCapReached(
            f"{whose} monthly usage cap is reached: {_amount(entry['measure'], entry['used'])} of "
            f"{_amount(entry['measure'], entry['limit'])} {MEASURE_WORDS[entry['measure']]} this month. It resets on "
            f"{resets.strftime('%-d %B %Y')} ({entry['timezone']}). A workspace admin can change the caps in "
            "Workspace settings → Usage.",
            cap={key: entry[key] for key in ("scope", "measure", "limit", "used", "resets_at", "timezone")},
        )


def cap_refusal(workspace, member, kind: str = UsageKind.AGENT_TURN) -> UsageCapReached | None:
    """The refusal a start would get, or None: `check_caps` for callers that report it their own way (a chat note,
    an automation run's log) rather than raise. One call is the whole check, for any start of `kind`."""
    try:
        check_caps(workspace, member, kind)
    except UsageCapReached as refusal:
        return refusal
    return None


# Summaries.

GROUPS = ("month", "member", "agent", "project", "model", "kind", "source")


# Aggregate aliases must not be field names (a later filter on `cost_usd` would mean the aggregate): `m_` + metric.
METRICS = (
    "runs",
    "coding_jobs",
    "agent_turns",
    "input_tokens",
    "output_tokens",
    "cached_read_tokens",
    "cached_write_tokens",
    "cost_usd",
    "duration_ms",
    "untracked_runs",
    "unpriced_runs",
)


def _metrics() -> dict:
    return {
        "m_runs": Count("id"),
        "m_coding_jobs": Count("id", filter=Q(kind=UsageKind.CODING_JOB)),
        "m_agent_turns": Count("id", filter=Q(kind=UsageKind.AGENT_TURN)),
        "m_input_tokens": Coalesce(Sum("input_tokens"), 0),
        "m_output_tokens": Coalesce(Sum("output_tokens"), 0),
        "m_cached_read_tokens": Coalesce(Sum("cached_read_tokens"), 0),
        "m_cached_write_tokens": Coalesce(Sum("cached_write_tokens"), 0),
        "m_cost_usd": Sum("cost_usd"),
        "m_duration_ms": Coalesce(Sum("duration_ms"), 0),
        # Ran, but the agent reported no tokens: only its duration is known.
        "m_untracked_runs": Count("id", filter=Q(tokens_reported=False)),
        # Has tokens, but its model has no price (yet).
        "m_unpriced_runs": Count("id", filter=Q(tokens_reported=True, cost_usd__isnull=True)),
    }


def _clean(row: dict) -> dict:
    out = {key: row[f"m_{key}"] for key in METRICS}
    out["tokens"] = int(out["input_tokens"]) + int(out["output_tokens"])
    out["cost_usd"] = float(out["cost_usd"]) if out["cost_usd"] is not None else None
    return out


def summarize(records, group_by: str | None, zone: ZoneInfo) -> dict:
    """Totals of `records`, and per `group_by` (one of `GROUPS`) when given, biggest first (months in order)."""
    result = {"totals": _clean(records.aggregate(**_metrics()))}
    if not group_by:
        return result
    if group_by == "month":
        rows = records.annotate(bucket=TruncMonth("started_at", tzinfo=zone)).values("bucket")
        keys = ("bucket",)
    elif group_by == "member":
        rows, keys = records.values("member_id", "member__display_name", "member__is_bot"), ("member_id",)
    elif group_by == "agent":
        rows, keys = records.values("agent", "agent_name"), ("agent", "agent_name")
    elif group_by == "project":
        rows = records.values("project_id", "project__name", "project__identifier")
        keys = ("project_id",)
    else:
        rows, keys = records.values(group_by), (group_by,)
    grouped = []
    for row in rows.annotate(**_metrics()).order_by(*keys):
        entry = _clean(row)
        if group_by == "month":
            entry["key"] = month_label(row["bucket"].astimezone(zone))
            entry["label"] = entry["key"]
        elif group_by == "member":
            entry["key"] = str(row["member_id"]) if row["member_id"] else None
            entry["label"] = row["member__display_name"] or ("Removed user" if not row["member_id"] else "")
            entry["is_bot"] = bool(row["member__is_bot"])
        elif group_by == "agent":
            entry["key"] = row["agent"] or None
            entry["label"] = row["agent_name"] or row["agent"] or "Unknown agent"
        elif group_by == "project":
            entry["key"] = str(row["project_id"]) if row["project_id"] else None
            entry["label"] = (
                f"{row['project__identifier']} {row['project__name']}".strip() if row["project_id"] else "No project"
            )
        else:
            entry["key"] = row[group_by] or None
            entry["label"] = row[group_by] or "Unknown"
        grouped.append(entry)
    if group_by != "month":
        grouped.sort(key=lambda entry: (-(entry["cost_usd"] or 0), -entry["tokens"], -entry["runs"]))
    result["results"] = grouped
    return result
