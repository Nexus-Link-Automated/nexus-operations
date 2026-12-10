# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""GitHub link-back endpoints.

- `POST /api/v1/github/webhook/`: the GitHub App's webhook. No personal token or cookie: a delivery is taken only
  with a valid `X-Hub-Signature-256` (`plane.coding.webhooks`). Answers 202 once the delivery is recorded; the work
  happens in a task.
- `GET .../coding-settings/github/`: for project admins, whether the webhook is set up, the latest delivery from
  the project's repository and the latest one that acted on the project, and whether the App has the permissions
  the project's link-back settings need.
"""

from django.core.cache import cache
from django.core.exceptions import RequestDataTooBig
from rest_framework import status
from rest_framework.permissions import AllowAny
from rest_framework.response import Response
from rest_framework.views import APIView

from plane.coding import github, webhooks
from plane.coding.exceptions import Forbidden
from plane.coding.github import GitHubError
from plane.coding.models import GitHubDelivery, ProjectCodingSettings
from plane.utils.host import base_host

from .base import CodingEndpointMixin

PERMISSION_CACHE_SECONDS = 300
WEBHOOK_PATH = "/api/v1/github/webhook/"
# What each link-back setting needs from the App, beyond what pull requests need already.
_NEEDS = {
    "retry_on_ci_failure": ("checks", github.CHECKS_PERMISSIONS),
    "follow_up_on_review": ("pull_requests", github.REVIEW_PERMISSIONS),
    "issue_sync": ("issues", github.ISSUES_PERMISSIONS),
}


class GitHubWebhookEndpoint(APIView):
    # GitHub holds no session or personal token: the signature is the only proof, checked in `post`.
    authentication_classes: list = []
    permission_classes = [AllowAny]
    # Unsigned deliveries are refused before any work; signed ones are GitHub's, whose bursts must not be dropped.
    throttle_classes: list = []

    def post(self, request):
        try:
            webhooks.require_secret()
            # Capped before the body is read: it is read in full to check its signature.
            try:
                length = int(request.META.get("CONTENT_LENGTH") or 0)
            except ValueError:
                length = 0
            if length > webhooks.max_body_bytes():
                raise webhooks.WebhookRefused("The delivery is too large.", "PAYLOAD_TOO_LARGE", 413)
            try:
                body = request.body
            except RequestDataTooBig:
                raise webhooks.WebhookRefused("The delivery is too large.", "PAYLOAD_TOO_LARGE", 413) from None
            if len(body) > webhooks.max_body_bytes():
                raise webhooks.WebhookRefused("The delivery is too large.", "PAYLOAD_TOO_LARGE", 413)
            webhooks.verify_signature(body, request.headers.get("X-Hub-Signature-256", ""))
            taken = webhooks.take_delivery(body, request.headers, request.content_type or "")
        except webhooks.WebhookRefused as refused:
            return Response({"error": refused.message, "code": refused.code}, status=refused.status)
        delivery = taken.delivery
        answer = {"delivery": delivery.delivery_id, "status": delivery.status, "duplicate": taken.duplicate}
        if taken.duplicate:
            return Response(answer, status=status.HTTP_200_OK)
        return Response(answer, status=status.HTTP_202_ACCEPTED if taken.queued else status.HTTP_200_OK)


def _delivery(delivery: GitHubDelivery | None, project) -> dict | None:
    if delivery is None:
        return None
    # A repository may be linked to projects in other workspaces: what a delivery did there is theirs.
    mine = delivery.project_id is None or delivery.project_id == project.id
    return {
        "delivery_id": delivery.delivery_id,
        "event": delivery.event,
        "action": delivery.action,
        "status": delivery.status,
        "result": delivery.result if mine else "Handled for another project linked to this repository.",
        "received_at": delivery.created_at,
        "processed_at": delivery.processed_at,
    }


def _permission(repo, name: str, permissions: dict) -> dict:
    """Whether the App's installation on `repo` grants `permissions`: asks GitHub for such a token (cached)."""
    key = f"coding:github:permission:{repo.full_name.lower()}:{name}"
    cached = cache.get(key)
    if cached is not None:
        return cached
    try:
        github.repo_token(repo, permissions)
        answer = {"status": "ok", "message": ""}
    except GitHubError as error:
        missing = error.status == 422
        answer = {"status": "missing" if missing else "unknown", "message": error.message}
    cache.set(key, answer, PERMISSION_CACHE_SECONDS)
    return answer


class ProjectGitHubStatusMixin(CodingEndpointMixin):
    def get(self, request, slug, project_id):
        """The webhook's status for this project. Project admins only."""
        if not self.access.is_admin:
            raise Forbidden("Only project admins can see the GitHub webhook's status.")
        project = self.access.project
        coding_settings = ProjectCodingSettings.objects.filter(project=project).first()
        repo = github.parse_repo(coding_settings.repo_url) if coding_settings else None
        latest = None
        if repo is not None:
            latest = GitHubDelivery.objects.filter(repo=repo.full_name.lower()).order_by("-created_at").first()
        acted = GitHubDelivery.objects.filter(project=project).order_by("-created_at").first()
        permissions = {}
        if repo is not None and github.app_configured():
            for field, (name, needed) in _NEEDS.items():
                if coding_settings is not None and getattr(coding_settings, field):
                    permissions[name] = _permission(repo, name, needed)
        try:
            url = f"{base_host(request=None).rstrip('/')}{WEBHOOK_PATH}"
        except Exception:
            url = WEBHOOK_PATH
        return Response(
            {
                "webhook_url": url,
                "webhook_configured": bool(webhooks.secret()),
                "app_configured": github.app_configured(),
                "repo": repo.full_name if repo else None,
                "events": sorted(webhooks.HANDLED_EVENTS),
                "last_delivery": _delivery(latest, project),
                "last_project_delivery": _delivery(acted, project),
                "permissions": permissions,
                "issue_sync_error": coding_settings.issue_sync_error if coding_settings else "",
                "issue_sync_error_at": coding_settings.issue_sync_error_at if coding_settings else None,
            }
        )
