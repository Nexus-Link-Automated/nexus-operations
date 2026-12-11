# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Files contacts attach to their requests: stored as work item attachments within Plane's limits, listed in the
portal only when a contact added them, and never reachable from another customer."""

from unittest import mock

import pytest
from django.utils import timezone

from plane.db.models import FileAsset
from plane.nexus.models import CustomerWorkItem
from plane.portal.models import PortalAttachment

from .conftest import no_tasks

UPLOAD = {"url": "https://storage.example.test/bucket", "fields": {"key": "k"}}


@pytest.fixture(autouse=True)
def storage():
    with (
        mock.patch("plane.settings.storage.S3Storage.__init__", return_value=None),
        mock.patch("plane.settings.storage.S3Storage.generate_presigned_post", return_value=UPLOAD) as post,
        mock.patch(
            "plane.settings.storage.S3Storage.generate_presigned_url",
            return_value="https://storage.example.test/f?sig=1",
        ) as url,
    ):
        yield {"post": post, "url": url}


def add(client, customer_request, **body):
    data = {"name": "screen.png", "type": "image/png", "size": 1024, **body}
    return client.post(f"requests/{customer_request.id}/attachments/", data)


@pytest.mark.contract
class TestAttachments:
    def test_attach_upload_list_and_download(self, world, portal_client, storage):
        client = portal_client(world["ada"])
        res = add(client, world["acme_request"], name="../../etc/passwd screen.png")
        assert res.status_code == 201, res.data
        assert res.data["upload_data"] == UPLOAD
        attachment_id = res.data["attachment"]["id"]
        row = PortalAttachment.objects.get(pk=attachment_id)
        asset = row.asset
        assert asset.issue_id == world["acme_item"].id and asset.entity_type == "ISSUE_ATTACHMENT"
        assert asset.created_by.is_bot and not asset.is_uploaded
        assert "/" not in asset.attributes["name"]
        # Not listed until the upload is confirmed.
        assert client.get(f"requests/{world['acme_request'].id}/attachments/").data == []
        with no_tasks():
            res = client.client.patch(
                client.url(f"requests/{world['acme_request'].id}/attachments/{attachment_id}/"),
                {},
                format="json",
                HTTP_X_PORTAL_CSRF=client.csrf,
            )
        assert res.status_code == 200
        asset.refresh_from_db()
        assert asset.is_uploaded
        rows = client.get(f"requests/{world['acme_request'].id}/attachments/").data
        assert [r["id"] for r in rows] == [attachment_id] and rows[0]["mine"] is True
        res = client.get(f"requests/{world['acme_request'].id}/attachments/{attachment_id}/")
        assert res.status_code == 302 and res["Location"] == "https://storage.example.test/f?sig=1"

    def test_limits(self, world, portal_client, settings, monkeypatch):
        from plane.portal.auth import PortalWriteThrottle

        client = portal_client(world["ada"])
        # More writes than a contact may make in a minute; the write limit is tested on its own.
        monkeypatch.setattr(PortalWriteThrottle, "rate", "100/minute")
        assert add(client, world["acme_request"], type="application/x-msdownload").data["code"] == "INVALID_FILE_TYPE"
        assert add(client, world["acme_request"], size=settings.FILE_SIZE_LIMIT + 1).data["code"] == "FILE_TOO_LARGE"
        assert add(client, world["acme_request"], size=0).data["code"] == "FILE_TOO_LARGE"
        assert add(client, world["acme_request"], size="big").data["code"] == "INVALID_FILE_SIZE"
        for _ in range(20):
            assert add(client, world["acme_request"]).status_code == 201
        res = add(client, world["acme_request"])
        assert res.status_code == 409 and res.data["code"] == "TOO_MANY_FILES"

    def test_needs_a_work_item(self, world, portal_client):
        CustomerWorkItem.objects.filter(customer_request=world["acme_request"]).delete()
        res = add(portal_client(world["ada"]), world["acme_request"])
        assert res.status_code == 409 and res.data["code"] == "NO_WORK_ITEM"

    def test_another_customers_files_are_out_of_reach(self, world, portal_client):
        gus = portal_client(world["gus"])
        created = add(gus, world["globex_request"]).data["attachment"]["id"]
        FileAsset.objects.filter(portal_attachment__id=created).update(is_uploaded=True)
        ada = portal_client(world["ada"])
        theirs = world["globex_request"].id
        assert ada.get(f"requests/{theirs}/attachments/").status_code == 404
        assert ada.get(f"requests/{theirs}/attachments/{created}/").status_code == 404
        assert add(ada, world["globex_request"]).status_code == 404
        # Through her own request's URL, the other customer's file is not found either.
        assert ada.get(f"requests/{world['acme_request'].id}/attachments/{created}/").status_code == 404
        res = ada.client.patch(
            ada.url(f"requests/{world['acme_request'].id}/attachments/{created}/"),
            {},
            format="json",
            HTTP_X_PORTAL_CSRF=ada.csrf,
        )
        assert res.status_code == 404

    def test_staff_attachments_and_deleted_files_are_not_listed(self, world, portal_client, admin):
        FileAsset.objects.create(
            attributes={"name": "internal.pdf", "type": "application/pdf", "size": 10},
            asset="ws/internal.pdf",
            size=10,
            workspace=world["acme_item"].workspace,
            project=world["acme_item"].project,
            issue=world["acme_item"],
            entity_type="ISSUE_ATTACHMENT",
            is_uploaded=True,
        )
        client = portal_client(world["ada"])
        created = add(client, world["acme_request"]).data["attachment"]["id"]
        FileAsset.objects.filter(portal_attachment__id=created).update(is_uploaded=True)
        url = f"requests/{world['acme_request'].id}/attachments/"
        assert [r["name"] for r in client.get(url).data] == ["screen.png"]
        FileAsset.objects.filter(portal_attachment__id=created).update(deleted_at=timezone.now())
        assert client.get(url).data == []
        assert client.get(f"{url}{created}/").status_code == 404

    def test_writes_need_the_csrf_token(self, world, portal_client):
        client = portal_client(world["ada"])
        res = client.post(
            f"requests/{world['acme_request'].id}/attachments/",
            {"name": "a.png", "type": "image/png", "size": 1},
            csrf=False,
        )
        assert res.status_code == 403
