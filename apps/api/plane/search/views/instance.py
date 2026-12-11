# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""God mode → Search: the embeddings endpoint, the index's state, and starting a backfill. Instance admins only."""

from django.db import transaction
from rest_framework import serializers, status
from rest_framework.response import Response

from plane.license.api.permissions import InstanceAdminPermission
from plane.license.api.serializers import INSTANCE_CONFIGURATION_MASK
from plane.license.api.views.base import BaseAPIView
from plane.license.models import InstanceConfiguration
from plane.license.utils.encryption import encrypt_data
from plane.search import backfill, vectors
from plane.search import config as search_config
from plane.search.models import DocumentKind, SearchDocument
from plane.search.tasks import run_search_backfill


class SearchSettingsSerializer(serializers.Serializer):
    enabled = serializers.BooleanField(required=False)
    base_url = serializers.CharField(required=False, allow_blank=True, max_length=500)
    model = serializers.CharField(required=False, allow_blank=True, max_length=200)
    # Write-only. The mask (as GET shows it) or leaving it out keeps the stored key; "" removes it.
    api_key = serializers.CharField(required=False, allow_blank=True, max_length=500, trim_whitespace=True)
    dimensions = serializers.IntegerField(required=False, min_value=1, max_value=search_config.MAX_DIMENSIONS)
    daily_token_limit = serializers.IntegerField(required=False, min_value=0, max_value=10_000_000_000)

    def validate_base_url(self, value):
        try:
            return search_config.validate_base_url(value)
        except ValueError as exc:
            raise serializers.ValidationError(str(exc))


def _payload():
    settings_ = search_config.embedding_settings()
    return {
        "embeddings": {
            "enabled": settings_.enabled,
            "base_url": settings_.base_url,
            "model": settings_.model,
            "api_key": INSTANCE_CONFIGURATION_MASK if settings_.api_key else "",
            "dimensions": settings_.dimensions or None,
            "daily_token_limit": settings_.daily_token_limit,
        },
        "vectors": vectors.status(),
        "text_config": search_config.text_config(),
        "trigrams": search_config.has_trigrams(),
        "ask_enabled": search_config.llm_configured(),
        "index": {kind: SearchDocument.objects.filter(kind=kind).count() for kind in DocumentKind.values},
        "backfill": backfill.describe(backfill.active_run() or backfill.SearchBackfill.objects.first()),
    }


def _store(key, value, encrypted=False):
    InstanceConfiguration.objects.update_or_create(
        key=key,
        defaults={
            "value": encrypt_data(value) if encrypted and value else value,
            "category": "SEARCH",
            "is_encrypted": encrypted,
        },
    )


class InstanceSearchSettingsEndpoint(BaseAPIView):
    permission_classes = [InstanceAdminPermission]

    def get(self, request):
        return Response(_payload())

    def patch(self, request):
        """Change the embeddings settings. Turning them on needs a base URL, a model and a vector size."""
        params = SearchSettingsSerializer(data=request.data)
        if not params.is_valid():
            return Response({"error": "The settings are not valid.", "errors": params.errors}, status=400)
        data = params.validated_data
        current = search_config.embedding_settings()
        merged = {
            "enabled": data.get("enabled", current.enabled),
            "base_url": data.get("base_url", current.base_url),
            "model": data.get("model", current.model),
            "dimensions": data.get("dimensions", current.dimensions),
        }
        if merged["enabled"] and not (merged["base_url"] and merged["model"] and merged["dimensions"]):
            return Response(
                {
                    "error": "Embeddings need a base URL, a model and a vector size.",
                    "code": "EMBEDDINGS_INCOMPLETE",
                },
                status=status.HTTP_400_BAD_REQUEST,
            )
        with transaction.atomic():
            if "enabled" in data:
                _store(search_config.EMBEDDINGS_ENABLED, "1" if data["enabled"] else "0")
            if "base_url" in data:
                _store(search_config.EMBEDDINGS_BASE_URL, data["base_url"])
            if "model" in data:
                _store(search_config.EMBEDDINGS_MODEL, data["model"].strip())
            if "dimensions" in data:
                _store(search_config.EMBEDDINGS_DIMENSIONS, str(data["dimensions"]))
            if "daily_token_limit" in data:
                _store(search_config.EMBEDDINGS_DAILY_TOKENS, str(data["daily_token_limit"]))
            if "api_key" in data and data["api_key"] != INSTANCE_CONFIGURATION_MASK:
                _store(search_config.EMBEDDINGS_API_KEY, data["api_key"], encrypted=True)
        search_config.forget_probes()
        return Response(_payload())


class InstanceSearchBackfillEndpoint(BaseAPIView):
    permission_classes = [InstanceAdminPermission]

    def get(self, request):
        """The active run, else the latest one, else null."""
        return Response(backfill.describe(backfill.active_run() or backfill.SearchBackfill.objects.first()))

    def post(self, request):
        """Start indexing everything (`rebuild: true` also rewrites unchanged rows). 409 while a run is active."""
        rebuild = request.data.get("rebuild", False)
        if not isinstance(rebuild, bool):
            return Response({"error": "rebuild must be true or false."}, status=status.HTTP_400_BAD_REQUEST)
        run, created = backfill.start(rebuild=rebuild, requested_by=request.user)
        if not created:
            return Response(
                {"error": "A backfill is already running.", "code": "BACKFILL_RUNNING", "run": backfill.describe(run)},
                status=status.HTTP_409_CONFLICT,
            )
        transaction.on_commit(lambda: run_search_backfill.delay(str(run.id)))
        return Response(backfill.describe(run), status=status.HTTP_202_ACCEPTED)


class InstanceSearchVectorsEndpoint(BaseAPIView):
    permission_classes = [InstanceAdminPermission]

    def post(self, request):
        """Create the embeddings table for the configured vector size (`recreate: true` replaces one of another
        size, and every document is embedded again). The `vector` extension must already be installed."""
        recreate = request.data.get("recreate", False)
        if not isinstance(recreate, bool):
            return Response({"error": "recreate must be true or false."}, status=status.HTTP_400_BAD_REQUEST)
        settings_ = search_config.embedding_settings()
        if not settings_.dimensions:
            return Response(
                {"error": "Set the vector size first.", "code": "EMBEDDINGS_INCOMPLETE"},
                status=status.HTTP_400_BAD_REQUEST,
            )
        try:
            outcome = vectors.ensure_table(settings_.dimensions, recreate=recreate)
        except vectors.EmbeddingError as exc:
            return Response({"error": str(exc), "code": "VECTORS_UNAVAILABLE"}, status=status.HTTP_409_CONFLICT)
        return Response({"result": outcome, **_payload()})
