/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { describe, expect, it } from "vitest";
import { ADDITIONAL_NOTIFICATION_CONTENT_MAP, slaNotificationValue } from "./content";

const sla = ADDITIONAL_NOTIFICATION_CONTENT_MAP.sla;

describe("SLA notifications", () => {
  it("says a warning and what is due", () => {
    const details = sla({
      field: "sla",
      verb: "warning",
      oldValue: "",
      newValue: "SLA warning: first response for “Login broken” (ACME) is due in 1h 05m of business time.",
    });
    expect(details).toEqual({
      action: "SLA warning:",
      value: "first response for “Login broken” (ACME) is due in 1h 05m of business time",
      showConnector: false,
    });
  });

  it("says a breach", () => {
    const details = sla({
      field: "sla",
      verb: "breached",
      oldValue: "",
      newValue: "SLA breached: resolution was due.",
    });
    expect(details?.action).toBe("SLA breached:");
    expect(details?.value).toBe("resolution was due");
  });

  it("copes with no text", () => {
    expect(slaNotificationValue(undefined)).toBe("");
    expect(sla({ field: "sla", verb: "warning", oldValue: undefined, newValue: undefined })?.value).toBe("");
  });
});
