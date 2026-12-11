/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import type { RouteConfig } from "@react-router/dev/routes";
import { index, layout, route } from "@react-router/dev/routes";

export default [
  index("./page.tsx"),
  route(":workspaceSlug/:projectId", "./[workspaceSlug]/[projectId]/page.tsx"),
  // A project's public intake form (plane.inbound): no sign-in.
  route("forms/:anchor", "./forms/[anchor]/page.tsx"),
  layout("./issues/[anchor]/layout.tsx", [route("issues/:anchor", "./issues/[anchor]/page.tsx")]),
  // Customer portal: a customer's contacts sign in with an emailed link and follow their own requests.
  layout("./portal/[portalKey]/layout.tsx", [
    route("portal/:portalKey", "./portal/[portalKey]/page.tsx"),
    route("portal/:portalKey/verify", "./portal/[portalKey]/verify/page.tsx"),
    route("portal/:portalKey/requests/:requestId", "./portal/[portalKey]/requests/[requestId]/page.tsx"),
  ]),
  // Catch-all route for 404 handling
  route("*", "./not-found.tsx"),
] satisfies RouteConfig;
