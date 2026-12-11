# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Automation rules, their runs, test (dry run) and run by hand. Each endpoint serves a project's rules
(`project_id` in the URL) and the workspace's rules (no `project_id`)."""

from functools import cached_property

from django.conf import settings
from django.db.models import Q
from rest_framework import status
from rest_framework.response import Response
from rest_framework.throttling import SimpleRateThrottle

from plane.automation import conditions as conditions_module
from plane.automation import engine, services
from plane.automation.access import RuleAccess, rule_access
from plane.automation.exceptions import AutomationError, Forbidden, NotFound
from plane.automation.models import AutomationRule, AutomationRun, RunStatus
from plane.automation.registry import ACTIONS, TRIGGERS
from plane.automation.serializers import (
    DraftTestSerializer,
    RuleSerializer,
    RuleWriteSerializer,
    RunDetailSerializer,
    RunSerializer,
    WorkItemSerializer,
    last_runs,
)
from plane.automation.recipes import recipes_for
from plane.automation.templates import VARIABLES
from plane.app.permissions.base import ROLE
from plane.db.models import ProjectMember
from plane.license.models import AgentDefinition
from plane.utils.permissions import WorkspaceUserPermission


class AutomationEndpointMixin:
    # Active members of the workspace in the URL; everything finer is `plane.automation.access`.
    permission_classes = [WorkspaceUserPermission]

    @cached_property
    def access(self) -> RuleAccess:
        return rule_access(self.request.user, self.kwargs["slug"], self.kwargs.get("project_id"))

    def handle_exception(self, exc):
        if isinstance(exc, AutomationError):
            return Response(exc.body(), status=exc.http_status)
        return super().handle_exception(exc)

    @staticmethod
    def invalid(errors) -> Response:
        return Response({"error": "The request is not valid.", "errors": errors}, status=400)

    def rules(self):
        return AutomationRule.objects.filter(workspace=self.access.workspace, project=self.access.project)

    def get_rule(self) -> AutomationRule:
        rule = self.rules().select_related("workspace", "project", "owner").filter(pk=self.kwargs["rule_id"]).first()
        if rule is None:
            raise NotFound("Automation rule not found.")
        return rule

    def issue_from(self, work_item_id):
        return self.access.visible_issue(work_item_id) if work_item_id else None

    def runs_of(self, rule):
        """The rule's runs the reader may see. A workspace rule runs on every project's work items, and its log
        shows their changes and fields: only the runs in projects the reader is a member of (or in none)."""
        queryset = AutomationRun.objects.filter(rule=rule)
        if rule.project_id is None:
            projects = ProjectMember.objects.filter(
                member=self.request.user, workspace=self.access.workspace, is_active=True, role__gte=ROLE.MEMBER.value
            ).values("project_id")
            queryset = queryset.filter(Q(project__isnull=True) | Q(project_id__in=projects))
        return queryset

    def run_context(self) -> dict:
        """Runs show customer data (a customer request's name, in runs from before events carried ids only) to
        workspace admins only, whatever the rule's scope."""
        return {"show_customer_data": self.access.is_workspace_admin}


class _ManualThrottle(SimpleRateThrottle):
    """Runs by hand and dry runs: `AUTOMATION_MANUAL_RUNS_PER_HOUR` (120) per person."""

    scope = "automation_manual"

    def get_rate(self):
        return f"{getattr(settings, 'AUTOMATION_MANUAL_RUNS_PER_HOUR', 120)}/hour"

    def get_cache_key(self, request, view):
        return f"{self.scope}:{request.user.pk}" if request.user and request.user.is_authenticated else None


class _Throttled:
    def get_throttles(self):
        return [*super().get_throttles(), _ManualThrottle()]


class AutomationRuleListMixin(AutomationEndpointMixin):
    def get(self, request, slug, project_id=None):
        """The rules, oldest first. Filter with `enabled` (true/false) and `trigger_type`."""
        queryset = self.rules().select_related("owner")
        enabled = request.GET.get("enabled")
        if enabled is not None:
            if enabled not in ("true", "false"):
                return self.invalid({"enabled": ["Must be true or false."]})
            queryset = queryset.filter(enabled=enabled == "true")
        trigger_type = request.GET.get("trigger_type")
        if trigger_type:
            if trigger_type not in TRIGGERS:
                return self.invalid({"trigger_type": [f"Must be one of {', '.join(TRIGGERS)}."]})
            queryset = queryset.filter(trigger_type=trigger_type)

        def results(rules):
            return RuleSerializer(rules, many=True, context={"last_runs": last_runs(rules)}).data

        return self.paginate(
            request=request,
            queryset=queryset,
            order_by="created_at",
            on_results=results,
            default_per_page=100,
            max_per_page=100,
        )

    def post(self, request, slug, project_id=None):
        """Create a rule. Project admins for a project's rules, workspace admins for the workspace's."""
        self.access.require_admin()
        serializer = RuleWriteSerializer(data=request.data)
        if not serializer.is_valid():
            return self.invalid(serializer.errors)
        scope = services.scope_for(self.access, request)
        rule = services.create_rule(self.access, serializer.validated_data, scope)
        return Response(RuleSerializer(rule).data, status=status.HTTP_201_CREATED)


class AutomationRuleDetailMixin(AutomationEndpointMixin):
    def get(self, request, slug, rule_id, project_id=None):
        return Response(RuleSerializer(self.get_rule()).data)

    def patch(self, request, slug, rule_id, project_id=None):
        """Change a rule; only what is sent changes. `{"enabled": false}` switches it off."""
        rule = self.get_rule()
        self.access.require_admin()
        serializer = RuleWriteSerializer(data=request.data, partial=True)
        if not serializer.is_valid():
            return self.invalid(serializer.errors)
        scope = services.scope_for(self.access, request, rule)
        rule = services.update_rule(rule, serializer.validated_data, scope)
        return Response(RuleSerializer(rule).data)

    def delete(self, request, slug, rule_id, project_id=None):
        """Delete a rule and its run log."""
        rule = self.get_rule()
        self.access.require_admin()
        rule.delete(soft=False)
        return Response(status=status.HTTP_204_NO_CONTENT)


class AutomationRuleTestMixin(_Throttled, AutomationEndpointMixin):
    def post(self, request, slug, rule_id, project_id=None):
        """Dry run: what the rule would do now on `work_item_id` (or none). Changes nothing; members and admins."""
        rule = self.get_rule()
        serializer = WorkItemSerializer(data=request.data or {})
        if not serializer.is_valid():
            return self.invalid(serializer.errors)
        issue = self.issue_from(serializer.validated_data.get("work_item_id"))
        return Response(engine.dry_run(rule, issue, actor=request.user))


class AutomationDraftTestMixin(_Throttled, AutomationEndpointMixin):
    def post(self, request, slug, project_id=None):
        """Dry run of a rule that is not saved yet (the builder's "Test"), on `work_item_id` (or none)."""
        serializer = DraftTestSerializer(data=request.data)
        if not serializer.is_valid():
            return self.invalid(serializer.errors)
        data = serializer.validated_data
        scope = services.scope_for(self.access, request)
        rule = services.draft_rule(self.access, data, scope)
        issue = self.issue_from(data.get("work_item_id"))
        return Response(engine.dry_run(rule, issue, actor=request.user))


class AutomationRuleRunMixin(_Throttled, AutomationEndpointMixin):
    def post(self, request, slug, rule_id, project_id=None):
        """Run the rule now, on `work_item_id` or none: members and admins. The conditions still apply; the run goes
        through the queue like any other (`202` with the queued run).

        A rule that acts with its owner's rights (a coding job on their machines, an agent task) or calls a webhook
        (sends data out) can only be run by hand by those who may change it, or by its owner: a member would otherwise
        point it at a work item of their choosing with someone else's rights."""
        rule = self.get_rule()
        restricted = services.uses_action_flag(rule.actions, "acts_as_owner") or services.uses_action_flag(
            rule.actions, "sensitive"
        )
        if restricted and rule.owner_id != request.user.id and not self.access.is_admin:
            raise Forbidden(
                "Only admins or the rule's owner can run a rule that acts with its owner's rights (a coding job or an "
                "agent task) or calls a webhook.",
                code="RULE_RUN_NOT_ALLOWED",
            )
        serializer = WorkItemSerializer(data=request.data or {})
        if not serializer.is_valid():
            return self.invalid(serializer.errors)
        issue = self.issue_from(serializer.validated_data.get("work_item_id"))
        if issue is None and _needs_item(rule):
            return self.invalid({"work_item_id": ["This rule acts on a work item: choose one."]})
        run = engine.start_manual(rule, request.user, issue)
        return Response(RunSerializer(run, context=self.run_context()).data, status=status.HTTP_202_ACCEPTED)


def _needs_item(rule) -> bool:
    for action in rule.actions or []:
        action_type = ACTIONS.get((action or {}).get("type"))
        if action_type is None:
            continue
        if action_type.provides_work_item:
            return False
        if action_type.needs_work_item_for((action or {}).get("config")):
            return True
    return False


class AutomationRunListMixin(AutomationEndpointMixin):
    def get(self, request, slug, rule_id, project_id=None):
        """The rule's runs, newest first. Filter with `status` and `work_item_id`."""
        rule = self.get_rule()
        queryset = self.runs_of(rule)
        value = request.GET.get("status")
        if value:
            if value not in RunStatus.values:
                return self.invalid({"status": [f"Must be one of {', '.join(RunStatus.values)}."]})
            queryset = queryset.filter(status=value)
        work_item_id = request.GET.get("work_item_id")
        if work_item_id:
            queryset = queryset.filter(issue_id=self.access.visible_issue(work_item_id).id)
        return self.paginate(
            request=request,
            queryset=queryset,
            order_by="-created_at",
            on_results=lambda runs: RunSerializer(runs, many=True, context=self.run_context()).data,
            default_per_page=50,
            max_per_page=100,
        )


class AutomationRunDetailMixin(AutomationEndpointMixin):
    def get(self, request, slug, rule_id, run_id, project_id=None):
        rule = self.get_rule()
        run = self.runs_of(rule).filter(pk=run_id).first()
        if run is None:
            raise NotFound("Run not found.")
        return Response(RunDetailSerializer(run, context=self.run_context()).data)


class AutomationTypesMixin(AutomationEndpointMixin):
    def get(self, request, slug):
        """The trigger and action types with their config schemas, the condition fields and operators, and the
        template variables: what the rule builder (and an agent) needs to write a rule."""
        workspace = self.access.workspace  # guests are refused
        return Response(
            {
                "triggers": [trigger.describe() for trigger in TRIGGERS.values()],
                "actions": [action.describe() for action in ACTIONS.values()],
                "conditions": conditions_module.describe(),
                "template_variables": [{"key": key, "description": text} for key, text in VARIABLES.items()],
                "max_actions": services.MAX_ACTIONS,
                "max_depth": engine.max_depth(),
                # For run_agent_task: the registry's enabled agents (never their configuration).
                "agents": [
                    {"id": str(agent.id), "name": agent.name, "slug": agent.slug, "adapter": agent.adapter}
                    for agent in AgentDefinition.objects.filter(is_enabled=True, deleted_at__isnull=True).order_by(
                        "name"
                    )
                ],
                # Ready-made rules to start from (`plane.automation.recipes`).
                "recipes": recipes_for(workspace),
            }
        )
