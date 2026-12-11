# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Every save of a work item, comment or page queues its search row to be written again (`indexing.schedule`).

Soft deletes are saves too, so they queue the removal. Hard deletes remove the row by its foreign key. Bulk updates
(`QuerySet.update`) send no signal: archiving, deleting or moving many items at once is still right in search
because who may see a row is checked against the live tables, and a bulk text change is picked up by the next
backfill.
"""

from django.db.models.signals import post_save
from django.dispatch import receiver

from plane.db.models import Issue, IssueComment, Page
from plane.search.indexing import schedule
from plane.search.models import DocumentKind


@receiver(post_save, sender=Issue, dispatch_uid="search_index_work_item")
def _work_item_saved(sender, instance, raw=False, **kwargs):
    if not raw:
        schedule(DocumentKind.WORK_ITEM, instance.pk)


@receiver(post_save, sender=IssueComment, dispatch_uid="search_index_comment")
def _comment_saved(sender, instance, raw=False, **kwargs):
    if not raw:
        schedule(DocumentKind.COMMENT, instance.pk)


@receiver(post_save, sender=Page, dispatch_uid="search_index_page")
def _page_saved(sender, instance, raw=False, **kwargs):
    if not raw:
        schedule(DocumentKind.PAGE, instance.pk)
