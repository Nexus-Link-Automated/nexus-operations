/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

export type TAnswerPart = { kind: "text"; text: string } | { kind: "citation"; n: number };

/**
 * An answer as text and `[n]` citations, in order. Only the numbers in `valid` become citations; any other bracket is
 * left as text (the API already removed citations to anything that was not a source).
 */
export function splitAnswer(answer: string, valid: Set<number>): TAnswerPart[] {
  const parts: TAnswerPart[] = [];
  const pattern = /\[(\d{1,3})\]/g;
  let last = 0;
  for (const match of answer.matchAll(pattern)) {
    const n = Number(match[1]);
    if (!valid.has(n)) continue;
    const at = match.index ?? 0;
    if (at > last) parts.push({ kind: "text", text: answer.slice(last, at) });
    parts.push({ kind: "citation", n });
    last = at + match[0].length;
  }
  if (last < answer.length) parts.push({ kind: "text", text: answer.slice(last) });
  return parts;
}
