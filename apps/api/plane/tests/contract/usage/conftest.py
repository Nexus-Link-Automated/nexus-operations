# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Fixtures for the usage tests: the coding fixtures (a workspace admin, a project with coding jobs set up), records
made directly, caps, and the URLs on both mounts."""

from datetime import datetime, timezone as dt_timezone
from decimal import Decimal
from uuid import uuid4

import pytest
from django.utils import timezone
from rest_framework.test import APIClient

from plane.tests.contract.coding.conftest import *  # noqa: F401,F403 - the coding fixtures, shared
from plane.tests.contract.coding.conftest import ADMIN, GUEST, MEMBER, client_for  # noqa: F401
from plane.usage.models import UsageCap, UsageKind, UsagePrice, UsageRecord, UsageSource


def session_for(user) -> APIClient:
    client = APIClient()
    client.force_authenticate(user=user)
    return client


@pytest.fixture
def usage_url(workspace):
    def url(suffix="", base="/api/v1", slug=None):
        return f"{base}/workspaces/{slug or workspace.slug}/usage/{suffix}"

    return url


@pytest.fixture
def make_record(workspace):
    def make(
        member,
        *,
        kind=UsageKind.CODING_JOB,
        input_tokens=0,
        output_tokens=0,
        cached_read_tokens=0,
        cost=None,
        started_at=None,
        project=None,
        agent="codex",
        agent_name="Codex",
        model="",
        reported=True,
        duration_ms=1000,
        in_workspace=None,
    ):
        return UsageRecord.objects.create(
            workspace=in_workspace or workspace,
            project=project,
            member=member,
            kind=kind,
            source=UsageSource.CODING_JOB if kind == UsageKind.CODING_JOB else UsageSource.AGENT_DM,
            agent=agent,
            agent_name=agent_name,
            model=model,
            tokens_reported=reported,
            input_tokens=input_tokens,
            output_tokens=output_tokens,
            cached_read_tokens=cached_read_tokens,
            cost_usd=None if cost is None else Decimal(str(cost)),
            duration_ms=duration_ms,
            turns=1,
            started_at=started_at or timezone.now(),
        )

    return make


@pytest.fixture
def make_cap(workspace):
    def make(scope="member", member=None, **limits):
        return UsageCap.objects.create(workspace=workspace, scope=scope, member=member, **limits)

    return make


@pytest.fixture
def make_price(db):
    def make(model, input_per_million="1", output_per_million="2", cached_input_per_million=None):
        return UsagePrice.objects.create(
            model=model,
            input_per_million=None if input_per_million is None else Decimal(input_per_million),
            output_per_million=None if output_per_million is None else Decimal(output_per_million),
            cached_input_per_million=None if cached_input_per_million is None else Decimal(cached_input_per_million),
        )

    return make


def utc(*parts) -> datetime:
    return datetime(*parts, tzinfo=dt_timezone.utc)


def fresh_slug() -> str:
    return f"ws-{uuid4().hex[:8]}"
