/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { describe, expect, it } from "vitest";
import { splitAnswer } from "./answer";

describe("splitAnswer", () => {
  it("turns valid [n] into citations and keeps the rest as text", () => {
    expect(splitAnswer("It broke [1] and was fixed [2][3].", new Set([1, 2]))).toEqual([
      { kind: "text", text: "It broke " },
      { kind: "citation", n: 1 },
      { kind: "text", text: " and was fixed " },
      { kind: "citation", n: 2 },
      { kind: "text", text: "[3]." },
    ]);
  });

  it("leaves an answer without citations whole", () => {
    expect(splitAnswer("Nothing found.", new Set())).toEqual([{ kind: "text", text: "Nothing found." }]);
  });
});
