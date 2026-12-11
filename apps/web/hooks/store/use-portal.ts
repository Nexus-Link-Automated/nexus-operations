/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useContext } from "react";
// mobx store
import { StoreContext } from "@/lib/store-context";
// types
import type { IPortalStore } from "@/store/portal.store";

export const usePortal = (): IPortalStore => {
  const context = useContext(StoreContext);
  if (context === undefined) throw new Error("usePortal must be used within StoreProvider");
  return context.portal;
};
