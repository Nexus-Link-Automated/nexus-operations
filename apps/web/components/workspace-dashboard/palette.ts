/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

/**
 * The dashboard's categorical colours, light and dark, given to groups in this fixed order and never cycled; a ninth
 * group folds into "Other", which is neutral grey.
 *
 * Not Plane's analytics palette (`CHART_COLOR_PALETTES`): checked with a colour-vision validator (OKLab, Machado 2009
 * simulation), its neighbours fail colour-blind separation (indigo next to violet: deltaE 2.3) and, in dark mode, six
 * of its colours sit outside the lightness band and one reads as grey. These eight pass every hard check in both
 * themes on adjacent pairs (worst CVD deltaE 9.1 light / 8.4 dark, normal vision 19.6 / 19.3). Three light colours are
 * under 3:1 against the surface, so every chart has a legend and a table view.
 */
export const DASHBOARD_PALETTE = {
  light: ["#2a78d6", "#eb6834", "#1baf7a", "#eda100", "#e87ba4", "#008300", "#6250d6", "#e34948"],
  dark: ["#3987e5", "#d95926", "#199e70", "#c98500", "#d55181", "#0ca30c", "#9085e9", "#e66767"],
};

export const OTHER_COLOUR = { light: "#8b8d98", dark: "#6f7280" };

export const seriesColour = (slot: number, dark: boolean) => {
  const palette = dark ? DASHBOARD_PALETTE.dark : DASHBOARD_PALETTE.light;
  if (slot < 0 || slot >= palette.length) return dark ? OTHER_COLOUR.dark : OTHER_COLOUR.light;
  return palette[slot];
};
