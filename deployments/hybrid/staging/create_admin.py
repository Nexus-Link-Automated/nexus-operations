# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Creates staging's own instance admin after a refresh, run by staging-restore.sh through
`manage.py shell`. The anonymised users cannot sign in, so this account is how people get
into staging: it is an instance admin and an admin of every workspace and project.

It reads STAGING_ADMIN_EMAIL and STAGING_ADMIN_PASSWORD from the environment, and is safe
to run again: it resets the password and adds any missing memberships.
"""

import os

from django.db import transaction

from plane.db.models import Profile, Project, ProjectMember, User, Workspace, WorkspaceMember
from plane.license.models import Instance, InstanceAdmin, InstanceConfiguration

ADMIN = 20

email = os.environ["STAGING_ADMIN_EMAIL"].strip().lower()
password = os.environ["STAGING_ADMIN_PASSWORD"]
if not email.endswith(".invalid") and not email.endswith(".test"):
    raise SystemExit("STAGING_ADMIN_EMAIL must be on a reserved domain such as staging.invalid.")
if len(password) < 12:
    raise SystemExit("STAGING_ADMIN_PASSWORD must have at least 12 characters.")

with transaction.atomic():
    user = User.objects.filter(email=email).first()
    if user is None:
        user = User(email=email, username="staging-admin", display_name="staging-admin")
    user.first_name = "Staging"
    user.last_name = "Admin"
    user.is_active = True
    user.is_email_verified = True
    user.is_password_autoset = False
    user.set_password(password)
    user.save()

    profile, _ = Profile.objects.get_or_create(user=user)
    profile.is_onboarded = True
    profile.is_tour_completed = True
    profile.onboarding_step = {key: True for key in profile.onboarding_step}

    instance = Instance.objects.order_by("created_at").last()
    if instance is not None:
        InstanceAdmin.objects.update_or_create(
            user=user, instance=instance, defaults={"role": ADMIN, "is_verified": True}
        )
    # Staging signs in with a password whatever production uses.
    InstanceConfiguration.objects.filter(key="ENABLE_EMAIL_PASSWORD").update(value="1")

    workspaces = 0
    for workspace in Workspace.objects.all():
        WorkspaceMember.objects.update_or_create(
            workspace=workspace, member=user, defaults={"role": ADMIN, "is_active": True}
        )
        workspaces += 1
        if profile.last_workspace_id is None:
            profile.last_workspace_id = workspace.id
    projects = 0
    for project in Project.objects.all():
        ProjectMember.objects.update_or_create(
            project=project, member=user, defaults={"role": ADMIN, "is_active": True}
        )
        projects += 1
    profile.save()

print(f"Staging admin {email}: instance admin, admin of {workspaces} workspaces and {projects} projects.")
