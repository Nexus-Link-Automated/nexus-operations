# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Searching the workspace, asking it, and what is available. Written once, mounted on both APIs (`views/__init__`)."""

import math
from datetime import datetime, time
from datetime import timezone as dt_timezone
from functools import cached_property

from rest_framework import serializers, status
from rest_framework.exceptions import Throttled
from rest_framework.response import Response

from plane.db.models import StateGroup, Workspace, WorkspaceMember
from plane.search import ask as search_ask
from plane.search import config as search_config
from plane.search import query as search_query
from plane.search import vectors
from plane.search.exceptions import Invalid, SearchError
from plane.search.scope import reader_for
from plane.search.throttles import search_throttles
from plane.utils.permissions import WorkspaceUserPermission


class _CommaList(serializers.CharField):
    def __init__(self, child, **kwargs):
        self.child = child
        super().__init__(**kwargs)

    def to_internal_value(self, data):
        if isinstance(data, list):
            data = ",".join(str(item) for item in data)
        raw = super().to_internal_value(data)
        return tuple(self.child.run_validation(part.strip()) for part in raw.split(",") if part.strip())


class _When(serializers.CharField):
    """An ISO date (the start of that day, UTC) or date and time."""

    def to_internal_value(self, data):
        raw = super().to_internal_value(data)
        when = serializers.DateTimeField().to_internal_value(raw) if "T" in raw or " " in raw else None
        if when is None:
            day = serializers.DateField().to_internal_value(raw)
            when = datetime.combine(day, time.min, tzinfo=dt_timezone.utc)
        return when


class FilterSerializer(serializers.Serializer):
    type = _CommaList(serializers.ChoiceField(choices=search_query.TYPES), required=False)
    project = serializers.UUIDField(required=False)
    state = _CommaList(serializers.UUIDField(), required=False)
    state_group = _CommaList(
        serializers.ChoiceField(choices=[group for group in StateGroup.values if group != StateGroup.TRIAGE]),
        required=False,
    )
    since = _When(required=False)
    until = _When(required=False)
    include_archived = serializers.BooleanField(required=False, default=False)

    def validate(self, data):
        if data.get("since") and data.get("until") and data["since"] >= data["until"]:
            raise serializers.ValidationError({"until": ["until must be later than since."]})
        return data

    def filters(self) -> search_query.Filters:
        data = self.validated_data
        return search_query.Filters(
            types=tuple(data.get("type") or search_query.TYPES),
            project=data.get("project"),
            states=tuple(data.get("state") or ()),
            state_groups=tuple(data.get("state_group") or ()),
            since=data.get("since"),
            until=data.get("until"),
            include_archived=data["include_archived"],
        )


class SearchParamsSerializer(FilterSerializer):
    q = serializers.CharField(
        min_length=search_query.MIN_QUERY_LENGTH,
        max_length=search_query.MAX_QUERY_LENGTH,
        error_messages={
            "blank": f"Type at least {search_query.MIN_QUERY_LENGTH} characters.",
            "required": f"Type at least {search_query.MIN_QUERY_LENGTH} characters.",
            "min_length": f"Type at least {search_query.MIN_QUERY_LENGTH} characters.",
            "max_length": f"Search for at most {search_query.MAX_QUERY_LENGTH} characters.",
        },
    )
    cursor = serializers.IntegerField(required=False, default=0, min_value=0, max_value=search_query.MAX_DEPTH)
    limit = serializers.IntegerField(
        required=False, default=search_query.DEFAULT_LIMIT, min_value=1, max_value=search_query.MAX_LIMIT
    )
    counts = serializers.BooleanField(required=False, default=False)


class AskSerializer(FilterSerializer):
    question = serializers.CharField(
        min_length=search_ask.MIN_QUESTION_LENGTH, max_length=search_ask.MAX_QUESTION_LENGTH, trim_whitespace=True
    )


class _SearchEndpointMixin:
    permission_classes = [WorkspaceUserPermission]
    # HTTP method -> the `settings.SEARCH_RATE_LIMITS` limit that applies to it, on top of the default throttles.
    rate_limits: dict = {}

    def get_throttles(self):
        throttles = super().get_throttles()
        limit = self.rate_limits.get(self.request.method)
        return throttles + search_throttles(limit) if limit else throttles

    @cached_property
    def workspace(self):
        return Workspace.objects.get(slug=self.kwargs["slug"])

    @cached_property
    def reader(self):
        role = (
            WorkspaceMember.objects.filter(workspace=self.workspace, member=self.request.user, is_active=True)
            .values_list("role", flat=True)
            .first()
        )
        return reader_for(self.request.user, self.workspace, role)

    def handle_exception(self, exc):
        if isinstance(exc, SearchError):
            return Response(exc.body(), status=exc.http_status)
        if isinstance(exc, serializers.ValidationError):
            return Response(Invalid(exc.detail).body(), status=status.HTTP_400_BAD_REQUEST)
        if isinstance(exc, Throttled):
            wait = math.ceil(exc.wait) if exc.wait is not None else None
            response = Response(
                {
                    "error": "Too many requests. Wait a moment and try again.",
                    "code": "RATE_LIMITED",
                    "retry_after": wait,
                },
                status=status.HTTP_429_TOO_MANY_REQUESTS,
            )
            if wait is not None:
                response["Retry-After"] = str(wait)
            return response
        return super().handle_exception(exc)


class WorkspaceSearchMixin(_SearchEndpointMixin):
    rate_limits = {"GET": "search"}

    def get(self, request, slug):
        """Work items, pages and messages matching `q` that the caller may see, best first.

        Filters: `type` (work_item, page, message; comma separated), `project`, `state` and `state_group` (work items
        only), `since` and `until` (ISO date or date-time: last update for work items and pages, sent for
        messages), `include_archived`. Paging: `cursor` (from `next_cursor`) and `limit` (1-50). `counts=true` adds
        the number of results per type, up to 100 (101 means more).
        """
        params = SearchParamsSerializer(data=request.query_params.dict())
        params.is_valid(raise_exception=True)
        data = params.validated_data
        filters = params.filters()
        query = search_query.parse(data["q"])
        body = {"query": data["q"], "results": [], "has_more": False, "next_cursor": None, "mode": "fulltext"}
        if not query.empty:
            ranked = search_query.rank(self.reader, query, filters, offset=data["cursor"], limit=data["limit"])
            body["results"] = search_query.present(self.reader, query, ranked.hits)
            body["has_more"] = ranked.has_more
            body["mode"] = ranked.mode
            if ranked.has_more and data["cursor"] + data["limit"] < search_query.MAX_DEPTH:
                body["next_cursor"] = str(data["cursor"] + data["limit"])
            else:
                body["has_more"] = False
        if data["counts"]:
            body["counts"] = (
                search_query.counts(self.reader, query, filters)
                if not query.empty
                else dict.fromkeys(search_query.TYPES, 0)
            )
        response = Response(body)
        response["Cache-Control"] = "private, no-store"
        return response


class WorkspaceAskMixin(_SearchEndpointMixin):
    rate_limits = {"POST": "ask"}

    def post(self, request, slug):
        """Ask the workspace: `question` (3-500 characters), with the same optional filters as search.

        Answers 409 `ASK_NOT_CONFIGURED` when the instance has no AI provider, 502 when the provider fails.
        """
        params = AskSerializer(data=request.data)
        params.is_valid(raise_exception=True)
        result = search_ask.ask(self.reader, params.validated_data["question"], params.filters())
        response = Response(result)
        response["Cache-Control"] = "private, no-store"
        return response


class WorkspaceSearchStatusMixin(_SearchEndpointMixin):
    def get(self, request, slug):
        """What this instance's search can do: `ask_enabled`, and `mode` (`hybrid` when embeddings are in use)."""
        ready, _ = vectors.readiness()
        ask_enabled = search_config.llm_configured()
        return Response(
            {
                "ask_enabled": ask_enabled,
                "ask_disabled_reason": None if ask_enabled else search_ask.NOT_CONFIGURED,
                "mode": "hybrid" if ready else "fulltext",
                "types": list(search_query.TYPES),
            }
        )
