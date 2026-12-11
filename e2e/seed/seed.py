# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Deterministic seed for the Playwright e2e stack.

Run inside the API container: python manage.py shell < e2e/seed/seed.py
(e2e/bin/stack-up.sh does this). It is idempotent, so running it again is harmless.

It finishes the instance setup (as God mode's setup would) and creates:
- an instance admin who is also the workspace and project admin;
- a workspace member and a workspace guest, both in the project with the same role;
- one workspace and one project with Plane's default states;
- a personal access token per user, for seeding through /api/v1;
- one enabled agent in the instance's agent registry (nothing runs it: the stack has no agent bridge).

Every user lands straight in the workspace: no onboarding, tour or workspace picker.
The last line printed is E2E_SEED_JSON=<json>, which stack-up.sh writes to e2e/.auth/seed.json.
The passwords and tokens only exist in this throwaway stack.
"""

import json

from django.core.cache import cache
from django.db import transaction

from plane.db.models import (
    APIToken,
    Profile,
    Project,
    ProjectIdentifier,
    ProjectMember,
    State,
    User,
    Workspace,
    WorkspaceMember,
)
from plane.db.models.state import DEFAULT_STATES
from plane.license.models import AgentDefinition, Instance, InstanceAdmin, InstanceConfiguration

PASSWORD = "E2e-Password-123!"
WORKSPACE = {"slug": "e2e", "name": "E2E Workspace"}
PROJECT = {"name": "E2E Project", "identifier": "E2E"}
AGENT = {"slug": "e2e-agent", "name": "E2E Agent"}
USERS = {
    "admin": {"email": "admin@e2e.example.com", "first_name": "Ada", "last_name": "Admin", "role": 20},
    "member": {"email": "member@e2e.example.com", "first_name": "Max", "last_name": "Member", "role": 15},
    "guest": {"email": "guest@e2e.example.com", "first_name": "Gus", "last_name": "Guest", "role": 5},
}
ONBOARDED = {"profile_complete": True, "workspace_create": True, "workspace_invite": True, "workspace_join": True}


def ensure_user(spec):
    user = User.objects.filter(email=spec["email"]).first()
    if user is None:
        user = User(email=spec["email"], username=spec["email"].split("@")[0])
    user.first_name = spec["first_name"]
    user.last_name = spec["last_name"]
    user.display_name = spec["first_name"].lower()
    user.is_active = True
    user.is_email_verified = True
    user.is_password_autoset = False
    user.set_password(PASSWORD)
    user.save()
    return user


def ensure_profile(user, workspace):
    profile, _ = Profile.objects.get_or_create(user=user)
    profile.is_onboarded = True
    profile.onboarding_step = ONBOARDED
    profile.is_tour_completed = True
    profile.last_workspace_id = workspace.id
    for field in ("is_navigation_tour_completed", "is_app_rail_docked"):
        if hasattr(profile, field):
            setattr(profile, field, True)
    profile.save()


def ensure_token(user):
    token = APIToken.objects.filter(user=user, label="e2e", is_active=True, workspace__isnull=True).first()
    if token is None:
        token = APIToken.objects.create(user=user, label="e2e", description="Playwright e2e seed", user_type=0)
    return token.token


with transaction.atomic():
    instance = Instance.objects.first()
    if instance is None:
        raise SystemExit("No instance registered yet: the API container registers it on start.")
    instance.is_setup_done = True
    instance.is_signup_screen_visited = True
    instance.instance_name = "Nexus E2E"
    instance.save()

    # Password sign-in on; nothing that would send mail or call out.
    for key, value in {"ENABLE_EMAIL_PASSWORD": "1", "ENABLE_MAGIC_LINK_LOGIN": "0", "ENABLE_SIGNUP": "0"}.items():
        InstanceConfiguration.objects.filter(key=key).update(value=value)

    users = {role: ensure_user(spec) for role, spec in USERS.items()}
    admin = users["admin"]
    InstanceAdmin.objects.get_or_create(user=admin, instance=instance, defaults={"role": 20})

    workspace = Workspace.objects.filter(slug=WORKSPACE["slug"]).first()
    if workspace is None:
        workspace = Workspace.objects.create(slug=WORKSPACE["slug"], name=WORKSPACE["name"], owner=admin)

    project = Project.objects.filter(workspace=workspace, identifier=PROJECT["identifier"]).first()
    if project is None:
        project = Project.objects.create(
            workspace=workspace,
            name=PROJECT["name"],
            identifier=PROJECT["identifier"],
            network=2,
            created_by=admin,
        )
        ProjectIdentifier.objects.get_or_create(
            name=project.identifier, workspace_id=workspace.id, defaults={"project": project}
        )
        State.objects.bulk_create(
            [
                State(
                    name=state["name"],
                    color=state["color"],
                    project=project,
                    sequence=state["sequence"],
                    workspace=workspace,
                    group=state["group"],
                    default=state.get("default", False),
                    created_by=admin,
                )
                for state in DEFAULT_STATES
            ]
        )

    for role, user in users.items():
        member_role = USERS[role]["role"]
        WorkspaceMember.objects.update_or_create(
            workspace=workspace, member=user, defaults={"role": member_role, "is_active": True}
        )
        ProjectMember.objects.update_or_create(
            workspace=workspace, project=project, member=user, defaults={"role": member_role, "is_active": True}
        )
        ensure_profile(user, workspace)

    agent, _ = AgentDefinition.objects.update_or_create(
        slug=AGENT["slug"],
        defaults={
            "name": AGENT["name"],
            "adapter": "claude",
            "default_permission_level": "ask_writes",
            "max_permission_level": "ask_writes",
            "is_enabled": True,
        },
    )

    result = {
        "agent": {"id": str(agent.id), "slug": agent.slug, "name": agent.name},
        "workspace": {"id": str(workspace.id), "slug": workspace.slug, "name": workspace.name},
        "project": {"id": str(project.id), "name": project.name, "identifier": project.identifier},
        "users": {
            role: {
                "id": str(user.id),
                "email": user.email,
                "password": PASSWORD,
                "display_name": user.display_name,
                "first_name": user.first_name,
                "token": ensure_token(user),
            }
            for role, user in users.items()
        },
    }

# The instance answer is cached for hours, and stack-up.sh asked before the setup was done.
cache.delete("/api/instances/")

print("E2E_SEED_JSON=" + json.dumps(result))
