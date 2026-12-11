# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Releases, release labels/tags/changelogs, milestones and initiatives (plane-sdk 0.3.1).

Permissions: workspace guests read, members write; deleting a release, initiative
or milestone takes its creator or an admin. Linked work items are only listed,
and only linkable, when the caller can view them (Plane's visible_issue_q: a
guest without guest_view_all_features sees only the work items they created).
Linked projects are only listed, and only linkable, when the caller can see them
(a member, or the project is public), as in Plane's project list. The same rule
holds for unlinking, and for the `progress` counts each release, milestone and
initiative carries (its visible work items by state group).

The web app's screens add three things to the SDK's surface: `progress`, a
`work_item_id` filter on each list (what the work item sidebar shows), and
`releases/<id>/changelog/generate/`, which drafts a changelog from the items.
"""

from html import escape
from uuid import UUID

from django.db import transaction
from django.db.models import Count, Exists, F, OuterRef, Q
from django.shortcuts import get_object_or_404
from rest_framework import status
from rest_framework.response import Response

from plane.api.serializers import ProjectSerializer
from plane.api.views.issue import visible_issue_q
from plane.db.models import Issue, Project, ProjectMember
from plane.nexus.models import (
    Initiative,
    InitiativeProject,
    InitiativeWorkItem,
    Milestone,
    MilestoneWorkItem,
    Release,
    ReleaseChangelog,
    ReleaseItemLabel,
    ReleaseLabel,
    ReleaseTag,
    ReleaseWorkItem,
)
from plane.nexus.pql import PQLError, apply_pql, pql_statement_timeout
from plane.nexus.serializers.release import (
    InitiativeSerializer,
    MilestoneSerializer,
    MilestoneWorkItemSerializer,
    InitiativeWorkItemSerializer,
    prefetch_assignees_and_labels,
    ReleaseChangelogSerializer,
    ReleaseLabelSerializer,
    ReleaseSerializer,
    ReleaseTagSerializer,
    ReleaseWorkItemSerializer,
)
from plane.utils.permissions import ProjectAdminPermission, WorkspaceOwnerPermission

from .base import NexusAPIView, NexusProjectAPIView


# ---------------------------------------------------------------- helpers


def _id_list(request, key):
    """The UUID list under `key` in the JSON body, or (None, error message)."""
    raw = request.data.get(key) if isinstance(request.data, dict) else None
    if isinstance(raw, str):
        raw = [raw]
    if not isinstance(raw, list) or not raw:
        return None, f"Send {key} as a non-empty list of ids."
    ids, bad = [], []
    for value in raw:
        try:
            ids.append(UUID(str(value)))
        except ValueError:
            bad.append(str(value))
    if bad:
        return None, f"Not valid ids in {key}: {', '.join(bad)}."
    return list(dict.fromkeys(ids)), None


def _unknown(requested, found_ids):
    found = {str(pk) for pk in found_ids}
    return [str(pk) for pk in requested if str(pk) not in found]


def _relink(model, lookup, defaults):
    """Create or revive a link row (a soft-deleted row would still hold the unique key)."""
    model.all_objects.update_or_create(**lookup, defaults={**defaults, "deleted_at": None})


STATE_GROUPS = ("backlog", "unstarted", "started", "completed", "cancelled")


def _empty_progress():
    return {"total": 0, **dict.fromkeys(STATE_GROUPS, 0)}


def _progress(links, parent_field, parent_ids, issues):
    """{parent id: {"total": n, "<state group>": n, ...}} over the linked work items in `issues`.

    `links` is the link model's manager or queryset, `parent_field` its foreign key to the parent.
    """
    progress = {str(pk): _empty_progress() for pk in parent_ids}
    if not progress:
        return progress
    rows = (
        links.filter(**{f"{parent_field}_id__in": list(parent_ids)}, issue__in=issues)
        .values(f"{parent_field}_id", "issue__state__group")
        .annotate(count=Count("issue_id", distinct=True))
    )
    for row in rows:
        counts = progress[str(row[f"{parent_field}_id"])]
        counts["total"] += row["count"]
        if row["issue__state__group"] in STATE_GROUPS:
            counts[row["issue__state__group"]] += row["count"]
    return progress


class _Base(NexusAPIView):
    def visible_issues(self):
        """Work items in this workspace the caller can view, by Plane's own rule."""
        return Issue.objects.filter(
            workspace__slug=self.workspace_slug,
            id__in=Issue.objects.filter(visible_issue_q(self.request.user)).values("id"),
        )

    def visible_projects(self):
        """Projects in this workspace the caller can see: a member, or the project is public."""
        member = ProjectMember.objects.filter(project_id=OuterRef("pk"), member=self.request.user, is_active=True)
        return Project.objects.filter(workspace__slug=self.workspace_slug).filter(Exists(member) | Q(network=2))

    def paginated_with_progress(self, request, queryset, serializer_class, progress_of, **context):
        """`paginated`, with each page's `progress` counted in one query (`progress_of(ids)`)."""

        def on_results(rows):
            rows = list(rows)
            return serializer_class(
                rows, many=True, context={**context, "progress": progress_of([row.pk for row in rows])}
            ).data

        return self.paginate(request=request, queryset=queryset, on_results=on_results)

    def work_item_filter(self, queryset, link_path):
        """`?work_item_id=`: only the rows linked to that work item, when the caller can view it.

        Returns (queryset, None) or (None, error Response).
        """
        raw = self.request.query_params.get("work_item_id")
        if not raw:
            return queryset, None
        try:
            work_item_id = UUID(str(raw))
        except ValueError:
            return None, self.error("work_item_id is not a valid id.")
        visible = self.visible_issues().filter(pk=work_item_id)
        # One filter() call, so both conditions hold for the same link row.
        links = {f"{link_path}__issue__in": visible, f"{link_path}__deleted_at__isnull": True}
        return queryset.filter(**links).distinct(), None

    def pql_filtered(self, queryset):
        return apply_pql(
            queryset,
            self.request.query_params.get("pql"),
            user=self.request.user,
            workspace_slug=self.workspace_slug,
        )

    def issues_for(self, request, key):
        """Resolve the work item ids in the body, or return (None, error Response)."""
        ids, err = _id_list(request, key)
        if err:
            return None, self.error(err)
        # The link responses carry each item's project identifier and state: one query, not two per item.
        issues = list(self.visible_issues().filter(pk__in=ids).select_related("project", "state"))
        missing = _unknown(ids, [issue.pk for issue in issues])
        if missing:
            return None, self.error(f"Work items not found in this workspace: {', '.join(missing)}.")
        return issues, None

    def can_delete(self, obj):
        return obj.created_by_id == self.request.user.id or WorkspaceOwnerPermission().has_permission(
            self.request, self
        )

    @staticmethod
    def invalid(serializer):
        return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)

    @staticmethod
    def pql_error(exc):
        return Response({"error": str(exc), "pql": [str(exc)]}, status=status.HTTP_400_BAD_REQUEST)


# ---------------------------------------------------------------- releases


def _latest_release_id(workspace_slug):
    return (
        Release.objects.filter(workspace__slug=workspace_slug, status="released", is_prerelease=False)
        .order_by(F("release_date").desc(nulls_last=True), "-created_at")
        .values_list("id", flat=True)
        .first()
    )


class _ReleaseBase(_Base):
    def releases(self):
        return Release.objects.filter(workspace__slug=self.workspace_slug).prefetch_related("label_links")

    def get_release(self, release_id):
        return get_object_or_404(self.releases(), pk=release_id)

    def release_context(self, *release_ids, **extra):
        return {
            "latest_release_id": _latest_release_id(self.workspace_slug),
            "progress": self.release_progress(release_ids),
            **extra,
        }

    def release_progress(self, release_ids):
        return _progress(ReleaseWorkItem.objects, "release", release_ids, self.visible_issues())


class ReleaseListCreateAPIEndpoint(_ReleaseBase):
    def get(self, request, slug):
        releases, err = self.work_item_filter(self.releases(), "work_item_links")
        if err:
            return err
        return self.paginated_with_progress(
            request,
            releases.order_by("-created_at"),
            ReleaseSerializer,
            self.release_progress,
            latest_release_id=_latest_release_id(slug),
        )

    def post(self, request, slug):
        workspace = self.get_workspace()
        serializer = ReleaseSerializer(data=request.data, context={"workspace": workspace})
        if not serializer.is_valid():
            return self.invalid(serializer)
        with transaction.atomic():
            release = serializer.save(workspace=workspace)
            ReleaseChangelog.objects.create(release=release, workspace=workspace)
        release = self.get_release(release.pk)
        return Response(
            ReleaseSerializer(release, context=self.release_context(release.pk)).data, status=status.HTTP_201_CREATED
        )


class ReleaseDetailAPIEndpoint(_ReleaseBase):
    def get(self, request, slug, release_id):
        return Response(ReleaseSerializer(self.get_release(release_id), context=self.release_context(release_id)).data)

    def patch(self, request, slug, release_id):
        release = self.get_release(release_id)
        serializer = ReleaseSerializer(
            release, data=request.data, partial=True, context={"workspace": release.workspace}
        )
        if not serializer.is_valid():
            return self.invalid(serializer)
        serializer.save()
        return Response(ReleaseSerializer(self.get_release(release_id), context=self.release_context(release_id)).data)

    def delete(self, request, slug, release_id):
        release = self.get_release(release_id)
        if not self.can_delete(release):
            return self.error("Only the creator or a workspace admin can delete a release.", http_status=403)
        release.delete(soft=False)
        return Response(status=status.HTTP_204_NO_CONTENT)


class ReleaseChangelogAPIEndpoint(_ReleaseBase):
    def changelog(self, release_id):
        release = self.get_release(release_id)
        changelog, _ = ReleaseChangelog.objects.get_or_create(
            release=release, defaults={"workspace_id": release.workspace_id}
        )
        return changelog

    def get(self, request, slug, release_id):
        return Response(ReleaseChangelogSerializer(self.changelog(release_id)).data)

    def patch(self, request, slug, release_id):
        changelog = self.changelog(release_id)
        serializer = ReleaseChangelogSerializer(changelog, data=request.data, partial=True)
        if not serializer.is_valid():
            return self.invalid(serializer)
        serializer.save()
        return Response(ReleaseChangelogSerializer(changelog).data)


# The changelog's sections, in order: a heading and the state groups it gathers.
CHANGELOG_SECTIONS = (
    ("Completed", ("completed",)),
    ("In progress", ("started",)),
    ("Planned", ("backlog", "unstarted")),
    ("Cancelled", ("cancelled",)),
)


def _doc_text(text):
    return [{"type": "text", "text": text}] if text else []


def build_changelog(issues):
    """A changelog drafted from work items: one section per state group, one bullet per item.

    Returns (description_html, description_json, description_stripped); the JSON is the matching
    ProseMirror doc, so an editor that renders description_json shows the same text.
    """
    html, doc, lines = [], [], []
    for heading, groups in CHANGELOG_SECTIONS:
        items = [issue for issue in issues if (issue.state.group if issue.state else "backlog") in groups]
        if not items:
            continue
        entries = [f"{issue.project.identifier}-{issue.sequence_id} {issue.name}" for issue in items]
        html.append(f"<h3>{escape(heading)}</h3>")
        html.append("<ul>" + "".join(f"<li><p>{escape(entry)}</p></li>" for entry in entries) + "</ul>")
        doc.append({"type": "heading", "attrs": {"level": 3}, "content": _doc_text(heading)})
        doc.append(
            {
                "type": "bulletList",
                "content": [
                    {"type": "listItem", "content": [{"type": "paragraph", "content": _doc_text(entry)}]}
                    for entry in entries
                ],
            }
        )
        lines.append(heading)
        lines.extend(entries)
    return "".join(html), {"type": "doc", "content": doc}, "\n".join(lines)


class ReleaseChangelogGenerateAPIEndpoint(ReleaseChangelogAPIEndpoint):
    """Drafts the changelog from the release's work items the caller can view.

    Returns the draft; with `"save": true` it also replaces the stored changelog.
    """

    def post(self, request, slug, release_id):
        release = self.get_release(release_id)
        save = request.data.get("save", False) if isinstance(request.data, dict) else False
        if not isinstance(save, bool):
            return self.error("save must be true or false.")
        issues = list(
            self.visible_issues()
            .filter(release_work_items__release=release)
            .select_related("project", "state")
            .order_by("project__identifier", "sequence_id")
        )
        if not issues:
            return self.error("The release has no work items to draft a changelog from.", code="NO_WORK_ITEMS")
        description_html, description_json, description_stripped = build_changelog(issues)
        if save:
            changelog = self.changelog(release_id)
            changelog.description_html = description_html
            changelog.description_json = description_json
            changelog.description_stripped = description_stripped
            changelog.save(update_fields=["description_html", "description_json", "description_stripped", "updated_at"])
        return Response(
            {
                "description_html": description_html,
                "description_json": description_json,
                "description_stripped": description_stripped,
                "work_item_count": len(issues),
                "saved": save,
            }
        )


class ReleaseWorkItemAPIEndpoint(_ReleaseBase):
    @pql_statement_timeout
    def get(self, request, slug, release_id):
        release = self.get_release(release_id)
        issues = self.visible_issues().filter(release_work_items__release=release)
        try:
            issues = self.pql_filtered(issues)
        except PQLError as exc:
            return self.pql_error(exc)
        issues = issues.select_related("project", "state").order_by("-created_at")
        return self.paginated(request, issues, ReleaseWorkItemSerializer)

    def post(self, request, slug, release_id):
        release = self.get_release(release_id)
        issues, err = self.issues_for(request, "work_item_ids")
        if err:
            return err
        for issue in issues:
            _relink(ReleaseWorkItem, {"release": release, "issue": issue}, {"workspace_id": release.workspace_id})
        return Response(ReleaseWorkItemSerializer(issues, many=True).data, status=status.HTTP_201_CREATED)

    def delete(self, request, slug, release_id):
        release = self.get_release(release_id)
        ids, err = _id_list(request, "work_item_ids")
        if err:
            return self.error(err)
        # Only the work items the caller can view, as for linking.
        ReleaseWorkItem.all_objects.filter(release=release, issue_id__in=ids, issue__in=self.visible_issues()).delete()
        return Response(status=status.HTTP_204_NO_CONTENT)


class ReleaseLabelListCreateAPIEndpoint(_Base):
    def get(self, request, slug):
        labels = ReleaseLabel.objects.filter(workspace__slug=slug).order_by("sort_order", "created_at")
        return self.paginated(request, labels, ReleaseLabelSerializer)

    def post(self, request, slug):
        workspace = self.get_workspace()
        serializer = ReleaseLabelSerializer(data=request.data, context={"workspace": workspace})
        if not serializer.is_valid():
            return self.invalid(serializer)
        serializer.save(workspace=workspace)
        return Response(serializer.data, status=status.HTTP_201_CREATED)


class ReleaseLabelDetailAPIEndpoint(_Base):
    def get_label(self, label_id):
        return get_object_or_404(ReleaseLabel, pk=label_id, workspace__slug=self.workspace_slug)

    def get(self, request, slug, label_id):
        return Response(ReleaseLabelSerializer(self.get_label(label_id)).data)

    def patch(self, request, slug, label_id):
        label = self.get_label(label_id)
        serializer = ReleaseLabelSerializer(
            label, data=request.data, partial=True, context={"workspace": label.workspace}
        )
        if not serializer.is_valid():
            return self.invalid(serializer)
        serializer.save()
        return Response(serializer.data)

    def delete(self, request, slug, label_id):
        self.get_label(label_id).delete(soft=False)
        return Response(status=status.HTTP_204_NO_CONTENT)


class ReleaseItemLabelAPIEndpoint(_ReleaseBase):
    """The labels one release carries; attaching never creates palette labels."""

    def get(self, request, slug, release_id):
        release = self.get_release(release_id)
        labels = ReleaseLabel.objects.filter(release_links__release=release).order_by("sort_order", "created_at")
        return self.paginated(request, labels, ReleaseLabelSerializer)

    def post(self, request, slug, release_id):
        release = self.get_release(release_id)
        ids, err = _id_list(request, "label_ids")
        if err:
            return self.error(err)
        labels = list(ReleaseLabel.objects.filter(workspace_id=release.workspace_id, pk__in=ids))
        missing = _unknown(ids, [label.pk for label in labels])
        if missing:
            return self.error(f"Release labels not found in this workspace: {', '.join(missing)}.")
        for label in labels:
            _relink(ReleaseItemLabel, {"release": release, "label": label}, {})
        return Response(ReleaseLabelSerializer(labels, many=True).data, status=status.HTTP_201_CREATED)

    def delete(self, request, slug, release_id):
        release = self.get_release(release_id)
        ids, err = _id_list(request, "label_ids")
        if err:
            return self.error(err)
        ReleaseItemLabel.all_objects.filter(release=release, label_id__in=ids).delete()
        return Response(status=status.HTTP_204_NO_CONTENT)


class ReleaseTagListCreateAPIEndpoint(_Base):
    def get(self, request, slug):
        tags = ReleaseTag.objects.filter(workspace__slug=slug).order_by("-created_at")
        return self.paginated(request, tags, ReleaseTagSerializer)

    def post(self, request, slug):
        workspace = self.get_workspace()
        serializer = ReleaseTagSerializer(data=request.data, context={"workspace": workspace})
        if not serializer.is_valid():
            return self.invalid(serializer)
        serializer.save(workspace=workspace)
        return Response(serializer.data, status=status.HTTP_201_CREATED)


class ReleaseTagDetailAPIEndpoint(_Base):
    def get_tag(self, tag_id):
        return get_object_or_404(ReleaseTag, pk=tag_id, workspace__slug=self.workspace_slug)

    def get(self, request, slug, tag_id):
        return Response(ReleaseTagSerializer(self.get_tag(tag_id)).data)

    def patch(self, request, slug, tag_id):
        tag = self.get_tag(tag_id)
        serializer = ReleaseTagSerializer(tag, data=request.data, partial=True, context={"workspace": tag.workspace})
        if not serializer.is_valid():
            return self.invalid(serializer)
        serializer.save()
        return Response(serializer.data)

    def delete(self, request, slug, tag_id):
        # Releases keep existing; their tag is cleared (SET_NULL).
        self.get_tag(tag_id).delete(soft=False)
        return Response(status=status.HTTP_204_NO_CONTENT)


# ---------------------------------------------------------------- milestones


class _MilestoneBase(NexusProjectAPIView, _Base):
    def milestones(self):
        return Milestone.objects.filter(workspace__slug=self.workspace_slug, project_id=self.project_id)

    def get_milestone(self, milestone_id):
        return get_object_or_404(self.milestones(), pk=milestone_id)

    def milestone_progress(self, milestone_ids):
        return _progress(MilestoneWorkItem.objects, "milestone", milestone_ids, self.visible_issues())

    def milestone_data(self, milestone):
        return MilestoneSerializer(milestone, context={"progress": self.milestone_progress([milestone.pk])}).data


class MilestoneListCreateAPIEndpoint(_MilestoneBase):
    def get(self, request, slug, project_id):
        self.get_project()
        milestones, err = self.work_item_filter(self.milestones(), "work_item_links")
        if err:
            return err
        return self.paginated_with_progress(
            request, milestones.order_by("-created_at"), MilestoneSerializer, self.milestone_progress
        )

    def post(self, request, slug, project_id):
        project = self.get_project()
        serializer = MilestoneSerializer(data=request.data)
        if not serializer.is_valid():
            return self.invalid(serializer)
        milestone = serializer.save(project=project, workspace_id=project.workspace_id)
        return Response(self.milestone_data(milestone), status=status.HTTP_201_CREATED)


class MilestoneDetailAPIEndpoint(_MilestoneBase):
    def get(self, request, slug, project_id, milestone_id):
        return Response(self.milestone_data(self.get_milestone(milestone_id)))

    def patch(self, request, slug, project_id, milestone_id):
        milestone = self.get_milestone(milestone_id)
        serializer = MilestoneSerializer(milestone, data=request.data, partial=True)
        if not serializer.is_valid():
            return self.invalid(serializer)
        serializer.save()
        return Response(self.milestone_data(milestone))

    def delete(self, request, slug, project_id, milestone_id):
        milestone = self.get_milestone(milestone_id)
        if milestone.created_by_id != request.user.id and not ProjectAdminPermission().has_permission(request, self):
            return self.error("Only the creator or a project admin can delete a milestone.", http_status=403)
        milestone.delete(soft=False)
        return Response(status=status.HTTP_204_NO_CONTENT)


class MilestoneWorkItemAPIEndpoint(_MilestoneBase):
    @pql_statement_timeout
    def get(self, request, slug, project_id, milestone_id):
        milestone = self.get_milestone(milestone_id)
        try:
            issues = self.pql_filtered(self.visible_issues().filter(project_id=milestone.project_id))
        except PQLError as exc:
            return self.pql_error(exc)
        links = (
            MilestoneWorkItem.objects.filter(milestone=milestone, issue__in=issues)
            .select_related("issue", "issue__project", "issue__state")
            .order_by("-created_at")
        )
        return self.paginated(request, links, MilestoneWorkItemSerializer)

    def post(self, request, slug, project_id, milestone_id):
        milestone = self.get_milestone(milestone_id)
        ids, err = _id_list(request, "issues")
        if err:
            return self.error(err)
        issues = list(Issue.objects.filter(project_id=milestone.project_id, pk__in=ids))
        missing = _unknown(ids, [issue.pk for issue in issues])
        if missing:
            return self.error(f"Work items not found in this project: {', '.join(missing)}.")
        for issue in issues:
            # One milestone per work item: adding it here moves it from any other.
            _relink(
                MilestoneWorkItem,
                {"issue": issue},
                {"milestone": milestone, "project_id": milestone.project_id, "workspace_id": milestone.workspace_id},
            )
        links = MilestoneWorkItem.objects.filter(milestone=milestone, issue_id__in=ids).select_related(
            "issue", "issue__project", "issue__state"
        )
        return Response(MilestoneWorkItemSerializer(links, many=True).data, status=status.HTTP_201_CREATED)

    def delete(self, request, slug, project_id, milestone_id):
        milestone = self.get_milestone(milestone_id)
        ids, err = _id_list(request, "issues")
        if err:
            return self.error(err)
        MilestoneWorkItem.all_objects.filter(milestone=milestone, issue_id__in=ids).delete()
        return Response(status=status.HTTP_204_NO_CONTENT)


# ---------------------------------------------------------------- initiatives


class _InitiativeBase(_Base):
    def initiatives(self):
        return Initiative.objects.filter(workspace__slug=self.workspace_slug)

    def get_initiative(self, initiative_id):
        return get_object_or_404(self.initiatives(), pk=initiative_id)

    def initiative_progress(self, initiative_ids):
        return _progress(InitiativeWorkItem.objects, "initiative", initiative_ids, self.visible_issues())

    def initiative_data(self, initiative):
        context = {"progress": self.initiative_progress([initiative.pk])}
        return InitiativeSerializer(initiative, context=context).data


class InitiativeListCreateAPIEndpoint(_InitiativeBase):
    def get(self, request, slug):
        initiatives, err = self.work_item_filter(self.initiatives(), "work_item_links")
        if err:
            return err
        return self.paginated_with_progress(
            request, initiatives.order_by("-created_at"), InitiativeSerializer, self.initiative_progress
        )

    def post(self, request, slug):
        workspace = self.get_workspace()
        serializer = InitiativeSerializer(data=request.data, context={"workspace": workspace})
        if not serializer.is_valid():
            return self.invalid(serializer)
        initiative = serializer.save(workspace=workspace)
        return Response(self.initiative_data(initiative), status=status.HTTP_201_CREATED)


class InitiativeDetailAPIEndpoint(_InitiativeBase):
    def get(self, request, slug, initiative_id):
        return Response(self.initiative_data(self.get_initiative(initiative_id)))

    def patch(self, request, slug, initiative_id):
        initiative = self.get_initiative(initiative_id)
        serializer = InitiativeSerializer(
            initiative, data=request.data, partial=True, context={"workspace": initiative.workspace}
        )
        if not serializer.is_valid():
            return self.invalid(serializer)
        serializer.save()
        return Response(self.initiative_data(initiative))

    def delete(self, request, slug, initiative_id):
        initiative = self.get_initiative(initiative_id)
        if not self.can_delete(initiative):
            return self.error("Only the creator or a workspace admin can delete an initiative.", http_status=403)
        initiative.delete(soft=False)
        return Response(status=status.HTTP_204_NO_CONTENT)


class InitiativeProjectAPIEndpoint(_InitiativeBase):
    def get(self, request, slug, initiative_id):
        initiative = self.get_initiative(initiative_id)
        projects = self.visible_projects().filter(nexus_initiative_links__initiative=initiative).order_by("name")
        return self.paginated(request, projects, ProjectSerializer)

    def post(self, request, slug, initiative_id):
        initiative = self.get_initiative(initiative_id)
        ids, err = _id_list(request, "project_ids")
        if err:
            return self.error(err)
        projects = list(self.visible_projects().filter(pk__in=ids))
        missing = _unknown(ids, [project.pk for project in projects])
        if missing:
            return self.error(f"Projects not found in this workspace: {', '.join(missing)}.")
        for project in projects:
            _relink(
                InitiativeProject,
                {"initiative": initiative, "project": project},
                {"workspace_id": initiative.workspace_id},
            )
        return Response(ProjectSerializer(projects, many=True).data, status=status.HTTP_201_CREATED)

    def delete(self, request, slug, initiative_id):
        initiative = self.get_initiative(initiative_id)
        ids, err = _id_list(request, "project_ids")
        if err:
            return self.error(err)
        # Only the projects the caller can see, as for linking.
        InitiativeProject.all_objects.filter(
            initiative=initiative, project_id__in=ids, project__in=self.visible_projects()
        ).delete()
        return Response(status=status.HTTP_204_NO_CONTENT)


class InitiativeWorkItemAPIEndpoint(_InitiativeBase):
    @pql_statement_timeout
    def get(self, request, slug, initiative_id):
        initiative = self.get_initiative(initiative_id)
        issues = self.visible_issues().filter(nexus_initiative_links__initiative=initiative)
        try:
            issues = self.pql_filtered(issues)
        except PQLError as exc:
            return self.pql_error(exc)
        issues = prefetch_assignees_and_labels(issues.select_related("project", "state")).order_by("-created_at")
        return self.paginated(request, issues, InitiativeWorkItemSerializer)

    def post(self, request, slug, initiative_id):
        initiative = self.get_initiative(initiative_id)
        issues, err = self.issues_for(request, "work_item_ids")
        if err:
            return err
        for issue in issues:
            _relink(
                InitiativeWorkItem,
                {"initiative": initiative, "issue": issue},
                {"workspace_id": initiative.workspace_id},
            )
        issues = prefetch_assignees_and_labels(
            self.visible_issues().filter(pk__in=[issue.pk for issue in issues]).select_related("project", "state")
        )
        return Response(InitiativeWorkItemSerializer(issues, many=True).data, status=status.HTTP_201_CREATED)

    def delete(self, request, slug, initiative_id):
        initiative = self.get_initiative(initiative_id)
        ids, err = _id_list(request, "work_item_ids")
        if err:
            return self.error(err)
        # Only the work items the caller can view, as for linking.
        InitiativeWorkItem.all_objects.filter(
            initiative=initiative, issue_id__in=ids, issue__in=self.visible_issues()
        ).delete()
        return Response(status=status.HTTP_204_NO_CONTENT)
