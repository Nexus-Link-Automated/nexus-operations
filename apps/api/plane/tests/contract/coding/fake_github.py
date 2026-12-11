# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""A small stand-in for GitHub's REST API, enough for `plane.coding.github`, `plane.coding.publish` and the GitHub
link-back (`plane.coding.linkback`).

It checks the App's JWT against the App's public key, hands out installation tokens (refusing permissions the
installation was not given, as GitHub does) and remembers what each one may do, and records every request so tests
can say exactly what the CRM asked GitHub for.
"""

import hashlib
import itertools
import json
import re
from dataclasses import dataclass, field

import httpx
import jwt
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa

APP_ID = "123456"


def make_key() -> tuple[str, object]:
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    pem = key.private_bytes(
        serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()
    ).decode()
    return pem, key.public_key()


@dataclass
class FakeRepo:
    owner: str
    name: str
    private: bool = False
    default_branch: str = "main"
    installation: int | None = 42
    refs: dict = field(default_factory=dict)
    commits: dict = field(default_factory=dict)
    # What the App's installation may do on the repository; a token asking for more is refused (422).
    app_permissions: dict = field(
        default_factory=lambda: {"contents": "write", "pull_requests": "write", "checks": "read", "issues": "write"}
    )
    # Pull requests by number: {"state", "merged", "head", "base", "title"}.
    pull_states: dict = field(default_factory=dict)
    # Check runs by head sha, their annotations by check run id, review comments by (number, review id).
    check_runs: dict = field(default_factory=dict)
    annotations: dict = field(default_factory=dict)
    review_comments: dict = field(default_factory=dict)
    issues: dict = field(default_factory=dict)
    # Collaborators' roles by login (admin, maintain, write, triage, read); others read a public repository.
    collaborators: dict = field(default_factory=lambda: {"reviewer": "write"})


class FakeGitHub:
    def __init__(self, public_key):
        self.public_key = public_key
        self.repos: dict[str, FakeRepo] = {}
        self.requests: list[tuple[str, str, dict | None, str]] = []
        self.tokens: dict[str, dict] = {}
        self.pulls: list[dict] = []
        self.counter = itertools.count(1)
        # path regex -> (status, body): forced answers for failure tests.
        self.fail: dict[str, tuple[int, dict]] = {}
        self.grant_extra = False
        self.no_draft = False

    def add_repo(self, owner="example", name="app", **kwargs) -> FakeRepo:
        repo = FakeRepo(owner=owner, name=name, **kwargs)
        base = "a" * 40
        repo.commits[base] = {"tree": "t" * 40}
        repo.refs[f"refs/heads/{repo.default_branch}"] = base
        self.repos[f"{owner}/{name}".lower()] = repo
        return repo

    @property
    def transport(self):
        return httpx.MockTransport(self.handle)

    # -- helpers

    def calls(self, method=None, pattern=""):
        return [r for r in self.requests if (method is None or r[0] == method) and re.search(pattern, r[1])]

    def _sha(self, *parts) -> str:
        return hashlib.sha1(("|".join(map(str, parts)) + str(next(self.counter))).encode()).hexdigest()

    def _auth(self, request):
        header = request.headers.get("authorization", "")
        return header[7:] if header.startswith("Bearer ") else None

    def _app(self, request) -> bool:
        token = self._auth(request)
        try:
            claims = jwt.decode(token, self.public_key, algorithms=["RS256"])
        except Exception:
            return False
        return claims.get("iss") == APP_ID and claims["exp"] - claims["iat"] <= 600

    def _token_for(self, request, repo: FakeRepo, permission: str, level: str) -> bool:
        grant = self.tokens.get(self._auth(request) or "")
        if not grant or grant["repo"] != f"{repo.owner}/{repo.name}".lower():
            return False
        have = grant["permissions"].get(permission)
        return have == level or (level == "read" and have == "write")

    # -- the API

    def handle(self, request: httpx.Request) -> httpx.Response:
        path = request.url.path
        body = json.loads(request.content) if request.content else None
        self.requests.append((request.method, path, body, self._auth(request) or ""))
        for pattern, (status, answer) in self.fail.items():
            if re.search(pattern, f"{request.method} {path}"):
                return httpx.Response(status, json=answer)

        if m := re.fullmatch(r"/repos/([^/]+)/([^/]+)/installation", path):
            if not self._app(request):
                return httpx.Response(401, json={"message": "Bad credentials"})
            repo = self.repos.get(f"{m[1]}/{m[2]}".lower())
            if repo is None or repo.installation is None:
                return httpx.Response(404, json={"message": "Not Found"})
            return httpx.Response(200, json={"id": repo.installation})

        if m := re.fullmatch(r"/app/installations/(\d+)/access_tokens", path):
            if not self._app(request):
                return httpx.Response(401, json={"message": "Bad credentials"})
            names = body.get("repositories") or []
            repos = [r for r in self.repos.values() if r.installation == int(m[1]) and r.name in names]
            if len(repos) != 1:
                return httpx.Response(422, json={"message": "There is at least one repository that does not exist"})
            for name, level in (body.get("permissions") or {}).items():
                have = repos[0].app_permissions.get(name)
                if have is None or (level == "write" and have != "write"):
                    return httpx.Response(
                        422, json={"message": "The permissions requested are not granted to this installation."}
                    )
            # As long as GitHub's real installation tokens (390 characters), which are past the old 255 cap.
            token = f"ghs_{(self._sha('token') * 7)[:386]}"
            permissions = dict(body.get("permissions") or {})
            granted = {**permissions, "metadata": "read"}
            if self.grant_extra:
                granted["administration"] = "write"
            self.tokens[token] = {"repo": f"{repos[0].owner}/{repos[0].name}".lower(), "permissions": permissions}
            return httpx.Response(
                201,
                json={
                    "token": token,
                    "expires_at": "2099-01-01T01:00:00Z",
                    "permissions": granted,
                    "repositories": [{"name": repos[0].name, "full_name": f"{repos[0].owner}/{repos[0].name}"}],
                },
            )

        m = re.fullmatch(r"/repos/([^/]+)/([^/]+)(/.*)?", path)
        if not m:
            return httpx.Response(404, json={"message": "Not Found"})
        repo = self.repos.get(f"{m[1]}/{m[2]}".lower())
        rest = m[3] or ""
        if repo is None:
            return httpx.Response(404, json={"message": "Not Found"})

        if rest == "" and request.method == "GET":
            if not self._auth(request) and not repo.private:
                return httpx.Response(200, json={"private": False, "default_branch": repo.default_branch})
            if not self._token_for(request, repo, "contents", "read"):
                return httpx.Response(404, json={"message": "Not Found"})
            return httpx.Response(200, json={"private": repo.private, "default_branch": repo.default_branch})

        if cp := re.fullmatch(r"/collaborators/([^/]+)/permission", rest):
            # Metadata: read, which every installation token has.
            grant = self.tokens.get(self._auth(request) or "")
            if not grant or grant["repo"] != f"{repo.owner}/{repo.name}".lower():
                return httpx.Response(403, json={"message": "Resource not accessible by integration"})
            role = repo.collaborators.get(cp[1].lower(), None if repo.private else "read")
            if role is None:
                return httpx.Response(404, json={"message": "Not Found"})
            legacy = {"maintain": "write", "triage": "read"}.get(role, role)
            return httpx.Response(200, json={"permission": legacy, "role_name": role, "user": {"login": cp[1]}})

        write = request.method != "GET"
        if rest.startswith("/pulls"):
            permission = "pull_requests"
        elif "check-runs" in rest:
            permission = "checks"
        elif rest.startswith("/issues"):
            permission = "issues"
        else:
            permission = "contents"
        if not self._token_for(request, repo, permission, "write" if write else "read"):
            return httpx.Response(403, json={"message": "Resource not accessible by integration"})

        if p := re.fullmatch(r"/pulls/(\d+)", rest):
            pull = repo.pull_states.get(int(p[1]))
            if pull is None:
                return httpx.Response(404, json={"message": "Not Found"})
            head = pull["head"]
            return httpx.Response(
                200,
                json={
                    "number": int(p[1]),
                    "state": pull["state"],
                    "merged": pull.get("merged", False),
                    "title": pull.get("title", ""),
                    "html_url": f"https://github.com/{repo.owner}/{repo.name}/pull/{p[1]}",
                    "head": {
                        "ref": head,
                        "sha": repo.refs.get(f"refs/heads/{head}", ""),
                        "repo": {"full_name": pull.get("head_repo", f"{repo.owner}/{repo.name}")},
                    },
                    "base": {"ref": pull.get("base", repo.default_branch)},
                },
            )
        if r := re.fullmatch(r"/pulls/(\d+)/reviews/(\d+)/comments", rest):
            return httpx.Response(200, json=repo.review_comments.get((int(r[1]), int(r[2])), []))
        if c := re.fullmatch(r"/commits/([0-9a-f]{40})/check-runs", rest):
            runs = repo.check_runs.get(c[1], [])
            return httpx.Response(200, json={"total_count": len(runs), "check_runs": runs})
        if a := re.fullmatch(r"/check-runs/(\d+)/annotations", rest):
            return httpx.Response(200, json=repo.annotations.get(int(a[1]), []))
        if i := re.fullmatch(r"/issues/(\d+)", rest):
            if request.method != "PATCH":
                return httpx.Response(404, json={"message": "Not Found"})
            repo.issues[int(i[1])] = body
            return httpx.Response(200, json={"number": int(i[1]), **body})
        if g := re.fullmatch(r"/git/refs/heads/(.+)", rest):
            if request.method != "PATCH":
                return httpx.Response(404, json={"message": "Not Found"})
            ref = f"refs/heads/{g[1]}"
            if ref not in repo.refs:
                return httpx.Response(422, json={"message": "Reference does not exist"})
            parents = repo.commits.get(body["sha"], {}).get("parents") or []
            if not body.get("force") and repo.refs[ref] not in parents:
                return httpx.Response(422, json={"message": "Update is not a fast forward"})
            repo.refs[ref] = body["sha"]
            return httpx.Response(200, json={"ref": ref, "object": {"sha": body["sha"]}})

        if c := re.fullmatch(r"/git/commits/([0-9a-f]{40})", rest):
            commit = repo.commits.get(c[1])
            if commit is None:
                return httpx.Response(404, json={"message": "Not Found"})
            return httpx.Response(200, json={"sha": c[1], "tree": {"sha": commit["tree"]}})
        if rest == "/git/blobs":
            return httpx.Response(201, json={"sha": self._sha("blob", body["content"])})
        if rest == "/git/trees":
            same = not body["tree"]
            return httpx.Response(201, json={"sha": body["base_tree"] if same else self._sha("tree", body)})
        if rest == "/git/commits":
            sha = self._sha("commit", body)
            repo.commits[sha] = {"tree": body["tree"], "parents": body["parents"]}
            return httpx.Response(201, json={"sha": sha})
        if rest == "/git/refs":
            if body["ref"] in repo.refs:
                return httpx.Response(422, json={"message": "Reference already exists"})
            repo.refs[body["ref"]] = body["sha"]
            return httpx.Response(201, json={"ref": body["ref"], "object": {"sha": body["sha"]}})
        if rest == "/pulls":
            if body.get("draft") and self.no_draft:
                return httpx.Response(
                    422, json={"message": "Draft pull requests are not supported in this repository."}
                )
            number = len(self.pulls) + 1
            self.pulls.append(body)
            repo.pull_states[number] = {
                "state": "open",
                "head": body["head"],
                "base": body["base"],
                "title": body["title"],
            }
            return httpx.Response(
                201, json={"number": number, "html_url": f"https://github.com/{repo.owner}/{repo.name}/pull/{number}"}
            )
        return httpx.Response(404, json={"message": "Not Found"})
