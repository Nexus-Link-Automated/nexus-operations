# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Rule conditions: validation, AND/OR groups, operators and relative dates."""

from datetime import date, timedelta

import pytest

from plane.automation import conditions
from plane.automation.registry import ConfigError

LABEL = "11111111-1111-1111-1111-111111111111"
OTHER = "22222222-2222-2222-2222-222222222222"


def cmp(field, op, value=None):
    node = {"field": field, "op": op}
    if value is not None:
        node["value"] = value
    return node


VALUES = {
    "priority": "high",
    "state_group": "started",
    "label_ids": [LABEL],
    "assignee_ids": [],
    "name": "Login breaks on Safari",
    "target_date": (date.today() + timedelta(days=2)).isoformat(),
    "start_date": None,
    "event.actor_is_bot": False,
}


@pytest.mark.unit
class TestValidate:
    @pytest.mark.parametrize(
        "rule",
        [
            {},
            {"all": []},
            {"all": [cmp("priority", "in", ["high", "urgent"])]},
            {"any": [cmp("label_ids", "contains", LABEL), {"all": [cmp("name", "contains", "safari")]}]},
            {"all": [cmp("target_date", "before", "today+3"), cmp("start_date", "is_empty")]},
            {"all": [cmp("event.actor_is_bot", "eq", False)]},
        ],
    )
    def test_valid(self, rule):
        assert conditions.validate(rule) == rule

    @pytest.mark.parametrize(
        "rule,where",
        [
            ({"all": [cmp("colour", "eq", "red")]}, "all[0].field"),
            ({"all": [cmp("priority", "contains", "hi")]}, "all[0].op"),
            ({"all": [cmp("priority", "eq", "huge")]}, "all[0].value"),
            ({"all": [cmp("priority", "in", [])]}, "all[0].value"),
            ({"all": [cmp("target_date", "before", "next week")]}, "all[0].value"),
            ({"all": [{"field": "name", "op": "eq"}]}, "all[0].value"),
            ({"all": [cmp("event.actor_is_bot", "eq", "yes")]}, "all[0].value"),
            ({"all": [], "any": []}, "conditions"),
            ({"all": "priority"}, "all"),
            ({"all": [{**cmp("name", "eq", "x"), "extra": 1}]}, "all[0]"),
            ({"all": [{"any": [{"all": [{"any": [cmp("name", "eq", "x")]}]}]}]}, "all[0].any[0].all[0]"),
        ],
    )
    def test_invalid(self, rule, where):
        with pytest.raises(ConfigError) as error:
            conditions.validate(rule)
        assert where in error.value.errors

    def test_too_many_comparisons(self):
        with pytest.raises(ConfigError):
            conditions.validate({"all": [cmp("name", "eq", str(i)) for i in range(51)]})


@pytest.mark.unit
class TestEvaluate:
    def test_empty_holds(self):
        assert conditions.evaluate({}, VALUES) == (True, [])
        assert conditions.evaluate({"all": []}, VALUES)[0] is True
        assert conditions.evaluate({"any": []}, VALUES)[0] is True

    def test_and(self):
        rule = {"all": [cmp("priority", "eq", "high"), cmp("label_ids", "contains", LABEL)]}
        matched, results = conditions.evaluate(rule, VALUES)
        assert matched is True and [r["result"] for r in results] == [True, True]
        rule["all"].append(cmp("assignee_ids", "is_not_empty"))
        assert conditions.evaluate(rule, VALUES)[0] is False

    def test_or(self):
        rule = {"any": [cmp("priority", "eq", "low"), cmp("name", "contains", "SAFARI")]}
        assert conditions.evaluate(rule, VALUES)[0] is True
        rule = {"any": [cmp("priority", "eq", "low"), cmp("name", "starts_with", "crash")]}
        assert conditions.evaluate(rule, VALUES)[0] is False

    def test_nested(self):
        rule = {
            "all": [
                cmp("state_group", "in", ["started", "unstarted"]),
                {"any": [cmp("label_ids", "contains", OTHER), cmp("priority", "gte", "high")]},
            ]
        }
        assert conditions.evaluate(rule, VALUES)[0] is True
        assert conditions.evaluate(rule, {**VALUES, "priority": "medium"})[0] is False

    @pytest.mark.parametrize(
        "op,value,expected",
        [
            ("gt", "medium", True),
            ("gt", "high", False),
            ("gte", "high", True),
            ("lt", "urgent", True),
            ("lte", "low", False),
            ("neq", "high", False),
            ("not_in", ["low"], True),
        ],
    )
    def test_priority_order(self, op, value, expected):
        assert conditions.evaluate({"all": [cmp("priority", op, value)]}, VALUES)[0] is expected

    @pytest.mark.parametrize(
        "op,value,expected",
        [
            ("before", "today+3", True),
            ("before", "today+2", False),
            ("on_or_before", "today+2", True),
            ("after", "today", True),
            ("eq", (date.today() + timedelta(days=2)).isoformat(), True),
            ("after", "today+10", False),
        ],
    )
    def test_relative_dates(self, op, value, expected):
        assert conditions.evaluate({"all": [cmp("target_date", op, value)]}, VALUES)[0] is expected

    def test_empty_date_never_before_or_after(self):
        assert conditions.evaluate({"all": [cmp("start_date", "before", "today")]}, VALUES)[0] is False
        assert conditions.evaluate({"all": [cmp("start_date", "is_empty")]}, VALUES)[0] is True

    def test_ids(self):
        assert conditions.evaluate({"all": [cmp("label_ids", "contains_any", [OTHER, LABEL])]}, VALUES)[0]
        assert not conditions.evaluate({"all": [cmp("label_ids", "contains_all", [OTHER, LABEL])]}, VALUES)[0]
        assert conditions.evaluate({"all": [cmp("label_ids", "not_contains", OTHER)]}, VALUES)[0]
        assert conditions.evaluate({"all": [cmp("label_ids", "contains", LABEL.upper())]}, VALUES)[0]

    def test_bool(self):
        assert conditions.evaluate({"all": [cmp("event.actor_is_bot", "eq", False)]}, VALUES)[0]
        assert not conditions.evaluate({"all": [cmp("event.actor_is_bot", "neq", False)]}, VALUES)[0]

    def test_results_name_each_comparison(self):
        _, results = conditions.evaluate({"all": [cmp("priority", "eq", "low")]}, VALUES)
        assert results == [{"field": "priority", "op": "eq", "value": "low", "actual": "high", "result": False}]
