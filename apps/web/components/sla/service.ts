/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { SlaService } from "@plane/services";

/** The one SLA service the components read timers and the report with (the policies go through the store). */
export const slaService = new SlaService();
