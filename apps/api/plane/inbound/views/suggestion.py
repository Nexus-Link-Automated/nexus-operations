# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""AI triage suggestions on an intake item: members and admins read, refresh, apply and dismiss them."""

from rest_framework import status
from rest_framework.response import Response

from plane.inbound import triage
from plane.inbound.exceptions import Conflict, Forbidden, NotFound, TooMany
from plane.inbound.models import IntakeSuggestion, SuggestionKind
from plane.inbound.serializers import suggestion_payload

from .base import InboundEndpointMixin


class _SuggestionMixin(InboundEndpointMixin):
    def suggestions(self, intake_issue):
        return IntakeSuggestion.objects.filter(intake_issue=intake_issue).select_related(
            "label", "duplicate_of", "duplicate_of__project"
        )

    def suggestion(self) -> IntakeSuggestion:
        self.access.require_member()
        intake_issue = self.access.intake_issue(self.kwargs["issue_id"])
        found = self.suggestions(intake_issue).filter(pk=self.kwargs["suggestion_id"]).first()
        if found is None:
            raise NotFound("Suggestion not found.")
        return found


class IntakeSuggestionListMixin(_SuggestionMixin):
    def get(self, request, slug, project_id, issue_id):
        self.access.require_member()
        intake_issue = self.access.intake_issue(issue_id)
        rows = self.suggestions(intake_issue)
        if request.query_params.get("status"):
            rows = rows.filter(status=request.query_params["status"])
        return Response({"ai_available": triage.llm_configured(), "results": [suggestion_payload(row) for row in rows]})

    def post(self, request, slug, project_id, issue_id):
        """Ask for fresh suggestions (open ones are replaced; decided ones are kept)."""
        self.access.require_member()
        intake_issue = self.access.intake_issue(issue_id)
        if not triage.llm_configured():
            raise Conflict("No AI provider is configured on this instance.", code="AI_NOT_CONFIGURED")
        if not triage.budget_left(self.access.project.id):
            raise TooMany(
                "This project used its AI triage calls for this hour. Try again later.", code="AI_BUDGET_USED"
            )
        from plane.inbound.tasks import triage_intake_item

        triage_intake_item.delay(str(intake_issue.id), None, True)
        return Response({"queued": True}, status=status.HTTP_202_ACCEPTED)


class IntakeSuggestionApplyMixin(_SuggestionMixin):
    def post(self, request, slug, project_id, issue_id, suggestion_id):
        suggestion = self.suggestion()
        if suggestion.kind == SuggestionKind.DUPLICATE and not self.access.is_admin:
            # Marking an intake item a duplicate closes it, which Plane's intake endpoints leave to project admins.
            raise Forbidden("Only project admins can mark an intake item as a duplicate.", code="ADMIN_ONLY")
        row = triage.apply(suggestion, request.user)
        return Response(suggestion_payload(self.suggestions(row.intake_issue).get(pk=row.pk)))


class IntakeSuggestionDismissMixin(_SuggestionMixin):
    def post(self, request, slug, project_id, issue_id, suggestion_id):
        row = triage.dismiss(self.suggestion(), request.user)
        return Response(suggestion_payload(self.suggestions(row.intake_issue).get(pk=row.pk)))
