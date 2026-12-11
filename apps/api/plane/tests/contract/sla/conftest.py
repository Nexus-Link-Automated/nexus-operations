# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

# ruff: noqa: F811  (fixtures imported from the automation tests are used as fixture arguments)

"""Fixtures for the SLA tests.

The default `create_user` is a workspace admin and project admin. The project has Todo (default), In Progress,
Waiting on customer, Done and Cancelled. A customer "ACME" has the option property "Tier" set to Gold.

`flow` runs everything queued on commit inside `with flow():`: `issue_activity`, the SLA sync, recompute and emit
tasks and the automation dispatch and execution, all through the real code paths (only Plane's notification and
webhook-model tasks are replaced). `flow.emitted` lists the SLA event ids sent to `emit_sla_event`.
"""

from contextlib import contextmanager
from datetime import timedelta
from unittest import mock
from uuid import uuid4

import pytest
from django.utils import timezone

from plane.nexus.models import (
    Customer,
    CustomerProperty,
    CustomerPropertyOption,
    CustomerPropertyValue,
    CustomerRequest,
    CustomerWorkItem,
)
from plane.sla.models import SLAPolicy
from plane.tests.contract.automation.conftest import (  # noqa: F401  (fixtures)
    ADMIN,
    GUEST,
    MEMBER,
    _reset_throttles,
    client_for,
    make_issue,
    make_state,
    make_user,
    other_workspace,
    session_for,
)
from plane.db.models import Label, Project, ProjectMember, State


@pytest.fixture
def project(db, workspace, create_user):
    project = Project.objects.create(name="App", identifier="APP", workspace=workspace, created_by=create_user)
    ProjectMember.objects.create(project=project, member=create_user, role=ADMIN, is_active=True)
    make_state(project, "Todo", group="unstarted", default=True)
    make_state(project, "In Progress")
    make_state(project, "Waiting on customer")
    make_state(project, "Done", group="completed")
    make_state(project, "Cancelled", group="cancelled")
    Label.objects.create(name="bug", project=project, workspace=workspace)
    return project


@pytest.fixture
def states(project):
    return {state.name.lower(): state for state in State.objects.filter(project=project)}


@pytest.fixture
def admin(create_user, api_key_client):
    return create_user, api_key_client


@pytest.fixture
def member(make_user, workspace, project):
    return make_user(MEMBER, workspace=workspace, project=project, name="Mia Member")


@pytest.fixture
def guest(make_user, workspace, project):
    return make_user(GUEST, workspace=workspace, project=project)


@pytest.fixture
def tier(workspace):
    prop = CustomerProperty.objects.create(
        workspace=workspace, name="tier", display_name="Tier", property_type="OPTION"
    )
    options = {
        name: CustomerPropertyOption.objects.create(workspace=workspace, property=prop, name=name)
        for name in ("Gold", "Silver")
    }
    return prop, options


@pytest.fixture
def customer(workspace, tier):
    prop, options = tier
    acme = Customer.objects.create(workspace=workspace, name="ACME")
    CustomerPropertyValue.objects.create(
        workspace=workspace, customer=acme, property=prop, value=str(options["Gold"].id), value_option=options["Gold"]
    )
    return acme


@pytest.fixture
def other_customer(workspace):
    return Customer.objects.create(workspace=workspace, name="Globex")


def make_policy(workspace, name="Standard", **fields):
    defaults = {
        "first_response_minutes": 60,
        "resolution_minutes": 240,
        "pause_states": [{"name": "Waiting on customer"}],
    }
    defaults.update(fields)
    last = SLAPolicy.objects.filter(workspace=workspace).count()
    return SLAPolicy.objects.create(workspace=workspace, name=name, sort_order=(last + 1) * 1000, **defaults)


@pytest.fixture(autouse=True)
def _reset_reconcile_watermark():
    from django.core.cache import cache

    from plane.sla.services import RECONCILE_KEY

    cache.delete(RECONCILE_KEY)
    yield
    cache.delete(RECONCILE_KEY)


def make_request(customer, issue=None, name="Login broken", created_by=None):
    request = CustomerRequest.objects.create(workspace_id=customer.workspace_id, customer=customer, name=name)
    if created_by is not None:
        # BaseModel.save takes the creator from the request's user; there is none here.
        CustomerRequest.objects.filter(pk=request.pk).update(created_by=created_by)
        request.created_by = created_by
    if issue is not None:
        link(request, issue)
    return request


def link(request, issue):
    return CustomerWorkItem.objects.create(
        workspace_id=request.workspace_id, customer=request.customer, customer_request=request, issue=issue
    )


class Flow:
    def __init__(self):
        self.emitted = []
        self.dispatched = []
        self.notifications = mock.MagicMock()


@pytest.fixture
def flow(django_capture_on_commit_callbacks):
    from plane.automation import engine
    from plane.automation import tasks as automation_tasks
    from plane.bgtasks.issue_activities_task import issue_activity
    from plane.sla import escalation, services
    from plane.sla import tasks as sla_tasks

    recorder = Flow()

    def emit(event_id):
        recorder.emitted.append(str(event_id))
        escalation.emit(event_id)

    def dispatch(event):
        recorder.dispatched.append(event)
        return engine.dispatch_and_queue(event)

    def execute(run_id):
        try:
            return engine.execute(run_id)
        except engine.RetryLater:
            return None

    def recompute(workspace_id, after=None):
        last = services.recompute_workspace(workspace_id, after=after)
        while last is not None:
            last = services.recompute_workspace(workspace_id, after=last)

    @contextmanager
    def run():
        with django_capture_on_commit_callbacks(execute=True):
            yield

    recorder.run = run
    with (
        mock.patch("plane.bgtasks.issue_activities_task.notifications", recorder.notifications),
        mock.patch("plane.bgtasks.webhook_task.model_activity.delay", mock.MagicMock()),
        mock.patch.object(issue_activity, "delay", side_effect=lambda **kwargs: issue_activity(**kwargs)),
        mock.patch.object(sla_tasks.sync_sla_request, "delay", side_effect=services.sync_request),
        mock.patch.object(sla_tasks.recompute_sla_timers, "delay", side_effect=recompute),
        mock.patch.object(sla_tasks.emit_sla_event, "delay", side_effect=emit),
        mock.patch.object(automation_tasks.dispatch_automation_event, "delay", side_effect=dispatch),
        mock.patch.object(automation_tasks.execute_automation_run, "delay", side_effect=execute),
    ):
        yield recorder


def ago(**kwargs):
    return timezone.now() - timedelta(**kwargs)


def uid():
    return uuid4().hex[:8]
