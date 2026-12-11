/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { describe, expect, it } from "vitest";
import { SlaServiceError } from "@plane/services";
import {
  clockText,
  emptyPolicy,
  errorsUnder,
  formToPayload,
  formatDuration,
  formatRate,
  joinMinutes,
  policyToForm,
  slaErrorMessage,
  splitMinutes,
  timerClocks,
} from "./helpers";
import { makeClock, makePolicy, makeTimer } from "./test-utils";

const t = (key: string, params?: Record<string, unknown>) => (params ? `${key} ${JSON.stringify(params)}` : key);

describe("formatDuration", () => {
  it("rounds down to the minute and shows the biggest units", () => {
    expect(formatDuration(59)).toBe("0m");
    expect(formatDuration(12 * 60 + 30)).toBe("12m");
    expect(formatDuration(3 * 3600 + 5 * 60)).toBe("3h 05m");
    expect(formatDuration(26 * 3600)).toBe("1d 2h");
    expect(formatDuration(-90 * 60)).toBe("1h 30m");
    expect(formatDuration(null)).toBe("");
  });

  it("splits and joins minutes", () => {
    expect(splitMinutes(90)).toEqual({ hours: 1, minutes: 30 });
    expect(splitMinutes(null)).toEqual({ hours: 0, minutes: 0 });
    expect(joinMinutes(1, 30)).toBe(90);
    expect(joinMinutes(0, 0)).toBeNull();
    expect(joinMinutes(-2, 5)).toBe(5);
  });
});

describe("clockText", () => {
  it("says time left, paused, overdue, met and breached", () => {
    expect(clockText(t, makeClock({ remaining_seconds: 3000 }))).toBe('sla.clock.left {"time":"50m"}');
    expect(clockText(t, makeClock({ status: "warning", remaining_seconds: 600 }))).toBe(
      'sla.clock.left {"time":"10m"}'
    );
    expect(clockText(t, makeClock({ status: "paused", remaining_seconds: 7200 }))).toBe(
      'sla.clock.paused_left {"time":"2h 00m"}'
    );
    expect(clockText(t, makeClock({ status: "paused", remaining_seconds: -60 }))).toBe(
      'sla.clock.paused_overdue {"time":"1m"}'
    );
    expect(clockText(t, makeClock({ status: "breached", remaining_seconds: -3900 }))).toBe(
      'sla.clock.overdue {"time":"1h 05m"}'
    );
    expect(
      clockText(t, makeClock({ status: "breached", remaining_seconds: -60, stopped_at: "2026-12-10T12:00:00Z" }))
    ).toBe("sla.status.breached");
    expect(clockText(t, makeClock({ status: "met", stopped_at: "2026-12-10T09:30:00Z" }))).toBe("sla.status.met");
  });
});

describe("timerClocks", () => {
  it("leaves out clocks that are not measured and puts the open, urgent ones first", () => {
    const timer = makeTimer("t1", {
      first_response: makeClock({ status: "met", stopped_at: "2026-12-10T09:20:00Z" }),
      resolution: makeClock({ status: "warning" }),
    });
    expect(timerClocks(timer).map((item) => item.metric)).toEqual(["resolution", "first_response"]);
    const only = makeTimer("t2", { first_response: makeClock({ status: "none", target_minutes: null }) });
    expect(timerClocks(only).map((item) => item.metric)).toEqual(["resolution"]);
  });
});

describe("the policy form", () => {
  it("round-trips a policy and leaves out what is empty", () => {
    const policy = makePolicy("p1", {
      match: { priorities: ["urgent"], customer_properties: [{ property_id: "prop", values: ["Gold"] }] },
      use_business_hours: true,
      business_hours: [{ weekday: 0, start: "09:00", end: "17:00" }],
      holidays: ["2026-12-25"],
    });
    const form = policyToForm(policy);
    form.match.customer_properties = [
      { property_id: " prop ", values: [" Gold", ""] },
      { property_id: "", values: ["x"] },
    ];
    form.match.project_ids = [];
    form.holidays = ["2026-12-25", ""];
    form.pause_states = [{ name: " Waiting " }, { name: "  " }, { name: "Blocked", group: "started" }];
    const payload = formToPayload(form);
    expect(payload.match).toEqual({
      priorities: ["urgent"],
      customer_properties: [{ property_id: "prop", values: ["Gold"] }],
    });
    expect(payload.holidays).toEqual(["2026-12-25"]);
    expect(payload.pause_states).toEqual([{ name: "Waiting" }, { name: "Blocked", group: "started" }]);
  });

  it("drops business hours and holidays when counting 24/7", () => {
    const payload = formToPayload({ ...emptyPolicy("Europe/Berlin"), name: " Gold ", holidays: ["2026-12-25"] });
    expect(payload.name).toBe("Gold");
    expect(payload.business_hours).toEqual([]);
    expect(payload.holidays).toEqual([]);
    expect(payload.timezone).toBe("Europe/Berlin");
  });
});

describe("errors", () => {
  it("collects field errors under a prefix", () => {
    const errors = { "match.priorities": "Bad.", "match.customer_properties[0].values": "Empty.", name: "Required." };
    expect(errorsUnder(errors, "match.customer_properties")).toBe("Empty.");
    expect(errorsUnder(errors, "match")).toBe("Bad. Empty.");
    expect(errorsUnder(errors, "escalation")).toBeUndefined();
  });

  it("words a refusal", () => {
    expect(slaErrorMessage(t, new SlaServiceError(400, { code: "INVALID_SLA_POLICY", error: "x" }))).toBe(
      "sla.errors.invalid"
    );
    expect(slaErrorMessage(t, new SlaServiceError(403, { error: "no" }))).toBe("sla.errors.forbidden");
    expect(slaErrorMessage(t, new SlaServiceError(404, { error: "SLA policy not found." }))).toBe(
      "SLA policy not found."
    );
    expect(slaErrorMessage(t, new Error("x"))).toBe("sla.errors.generic");
  });

  it("formats a rate", () => {
    expect(formatRate(0.5)).toBe("50%");
    expect(formatRate(0.1234)).toBe("12.3%");
    expect(formatRate(null)).toBe("—");
  });
});
