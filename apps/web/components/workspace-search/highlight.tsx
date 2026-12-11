/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import type { TSearchSnippetSegment } from "@plane/types";
import { cn } from "@plane/utils";

/** Text with its matching words marked. The API sends plain text only; it is rendered as text, never as HTML. */
export function SearchHighlight({
  segments,
  className,
  as: Element = "p",
}: {
  segments: TSearchSnippetSegment[];
  className?: string;
  as?: "p" | "span";
}) {
  return (
    <Element className={cn("break-words", className)}>
      {segments.map((segment, index) => {
        // A snippet is replaced whole, never reordered, so its segments' places are their identity.
        const key = index;
        return segment.match ? (
          <mark key={key} className="rounded-sm bg-accent-subtle px-0.5 text-primary">
            {segment.text}
          </mark>
        ) : (
          <span key={key}>{segment.text}</span>
        );
      })}
    </Element>
  );
}
