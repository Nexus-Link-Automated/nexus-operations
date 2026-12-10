# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Work logs get the day the work was done (`logged_on`), which time reports group by.

Existing logs take the day they were written. The column keeps a database default (today), so an API still on the
old code while this has run can go on writing logs. Rolling back drops the column; the logs themselves are kept.

`nexus_work_logs` holds one row per time entry a person types, so the backfill is one UPDATE and the indexes are
built in this migration's transaction (a short lock on this table only), not concurrently.
"""

from django.db import migrations, models
from django.db.models.functions import Cast, Now, TruncDate

import plane.nexus.models.work_item


def backfill_logged_on(apps, schema_editor):
    WorkItemWorkLog = apps.get_model("nexus", "WorkItemWorkLog")
    WorkItemWorkLog.objects.update(logged_on=TruncDate("created_at"))


class Migration(migrations.Migration):
    dependencies = [
        ("nexus", "0001_initial"),
    ]

    operations = [
        migrations.AlterModelOptions(
            name="workitemworklog",
            options={"ordering": ("-logged_on", "-created_at")},
        ),
        migrations.AddField(
            model_name="workitemworklog",
            name="logged_on",
            field=models.DateField(
                db_default=Cast(Now(), models.DateField()), default=plane.nexus.models.work_item.today
            ),
        ),
        migrations.RunPython(backfill_logged_on, migrations.RunPython.noop),
        migrations.AddIndex(
            model_name="workitemworklog",
            index=models.Index(fields=["project", "logged_on"], name="nexus_worklog_project_day"),
        ),
        migrations.AddIndex(
            model_name="workitemworklog",
            index=models.Index(fields=["logged_by", "logged_on"], name="nexus_worklog_logger_day"),
        ),
    ]
