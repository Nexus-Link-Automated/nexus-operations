# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Small GitHub webhook payloads in GitHub's documented shapes (only the fields the CRM reads, plus a few it must
ignore), and a client that signs and posts them like GitHub does."""

import json
import uuid
from datetime import UTC, datetime, timedelta

from rest_framework.test import APIClient

from plane.coding.webhooks import sign

SECRET = "test-webhook-secret"
URL = "/api/v1/github/webhook/"
REPO = {"id": 1, "name": "app", "full_name": "example/app", "private": False, "owner": {"login": "example"}}
INSTALLATION = {"id": 42}
HEAD = "c" * 40
# When things happened on GitHub: recent, as in a live delivery (older events are refused as replays).
NOW = datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")
LONG_AGO = (datetime.now(UTC) - timedelta(days=30)).strftime("%Y-%m-%dT%H:%M:%SZ")


def deliver(event: str, payload: dict, *, secret: str = SECRET, delivery: str | None = None, signature=None):
    body = json.dumps(payload).encode()
    headers = {
        "HTTP_X_GITHUB_EVENT": event,
        "HTTP_X_GITHUB_DELIVERY": delivery or str(uuid.uuid4()),
        "HTTP_USER_AGENT": "GitHub-Hookshot/abc123",
    }
    if signature is None:
        headers["HTTP_X_HUB_SIGNATURE_256"] = sign(body, secret)
    elif signature is not False:
        headers["HTTP_X_HUB_SIGNATURE_256"] = signature
    return APIClient().post(URL, body, content_type="application/json", **headers)


def pull_request_closed(number=1, merged=True, head_ref="nexus/fix-bug/abcd1234", merged_by="octocat", **extra):
    pull = {
        "number": number,
        "html_url": f"https://github.com/example/app/pull/{number}",
        "state": "closed",
        "title": "APP-1 Fix: Login breaks",
        "merged": merged,
        "merged_at": NOW if merged else None,
        "closed_at": NOW,
        "merged_by": {"login": merged_by, "type": "User"} if merged else None,
        "head": {"ref": head_ref, "sha": HEAD, "repo": {"full_name": "example/app"}},
        "base": {"ref": "main", "sha": "a" * 40},
        "user": {"login": "nexus-coding[bot]", "type": "Bot"},
        **extra,
    }
    return {
        "action": "closed",
        "number": number,
        "pull_request": pull,
        "repository": REPO,
        "installation": INSTALLATION,
        "sender": {"login": merged_by, "type": "User"},
    }


def check_suite_completed(conclusion="failure", head_sha=HEAD, numbers=(1,), head_branch="nexus/fix-bug/abcd1234"):
    return {
        "action": "completed",
        "check_suite": {
            "id": 5,
            "head_branch": head_branch,
            "head_sha": head_sha,
            "status": "completed",
            "conclusion": conclusion,
            "updated_at": NOW,
            "app": {"slug": "github-actions", "name": "GitHub Actions"},
            "pull_requests": [
                {"number": n, "head": {"ref": head_branch, "sha": head_sha}, "base": {"ref": "main"}} for n in numbers
            ],
        },
        "repository": REPO,
        "installation": INSTALLATION,
        "sender": {"login": "github-actions[bot]", "type": "Bot"},
    }


def check_run_completed(conclusion="failure", head_sha=HEAD, numbers=(1,), name="test", head_branch=""):
    return {
        "action": "completed",
        "check_run": {
            "id": 4,
            "name": name,
            "head_sha": head_sha,
            "status": "completed",
            "conclusion": conclusion,
            "completed_at": NOW,
            "html_url": "https://github.com/example/app/runs/4",
            "output": {"title": "1 test failed", "summary": "test_login failed", "text": None, "annotations_count": 0},
            "check_suite": {"id": 5, "head_branch": head_branch},
            "pull_requests": [{"number": n, "head": {"sha": head_sha}} for n in numbers],
        },
        "repository": REPO,
        "installation": INSTALLATION,
        "sender": {"login": "github-actions[bot]", "type": "Bot"},
    }


def run(run_id, name, conclusion="failure", status="completed", annotations=0, summary="It failed."):
    """A check run as `GET /commits/{sha}/check-runs` lists it."""
    return {
        "id": run_id,
        "name": name,
        "status": status,
        "conclusion": conclusion if status == "completed" else None,
        "html_url": f"https://github.com/example/app/runs/{run_id}",
        "output": {"title": f"{name}: {conclusion}", "summary": summary, "text": "", "annotations_count": annotations},
    }


def review_submitted(number=1, review_id=80, state="changes_requested", body="Please rename x.", association="MEMBER"):
    return {
        "action": "submitted",
        "review": {
            "id": review_id,
            "body": body,
            "state": state,
            "html_url": f"https://github.com/example/app/pull/{number}#pullrequestreview-{review_id}",
            "user": {"login": "reviewer", "type": "User"},
            "author_association": association,
            "submitted_at": NOW,
            "commit_id": HEAD,
        },
        "pull_request": {
            "number": number,
            "html_url": f"https://github.com/example/app/pull/{number}",
            "state": "open",
            "title": "APP-1 Fix: Login breaks",
            "head": {"ref": "nexus/fix-bug/abcd1234", "sha": HEAD, "repo": {"full_name": "example/app"}},
        },
        "repository": REPO,
        "installation": INSTALLATION,
        "sender": {"login": "reviewer", "type": "User"},
    }


def issue_event(action="opened", number=7, title="Crash on save", body="Steps:\n1. Save", sender="someone", **extra):
    return {
        "action": action,
        "issue": {
            "number": number,
            "title": title,
            "body": body,
            "html_url": f"https://github.com/example/app/issues/{number}",
            "state": "closed" if action == "closed" else "open",
            "state_reason": extra.pop("state_reason", "completed" if action == "closed" else None),
            "created_at": NOW,
            "closed_at": NOW if action == "closed" else None,
            "user": {"login": "someone", "type": "User"},
            **extra,
        },
        "repository": REPO,
        "installation": INSTALLATION,
        "sender": {"login": sender, "type": "Bot" if sender.endswith("[bot]") else "User"},
    }
