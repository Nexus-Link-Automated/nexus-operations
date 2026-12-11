/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useState } from "react";
// plane imports
import { InputField } from "@makeplane/propel/components/input-field";
import { SelectField } from "@makeplane/propel/components/select-field";
import { useTranslation } from "@plane/i18n";
import type { TWorkLogRange } from "@plane/types";
// local imports
import type { TTimeRangePreset } from "./helpers";
import { TIME_RANGE_PRESETS, presetRange, rangeProblem } from "./helpers";

export type TRangeChoice = TTimeRangePreset | "custom";

type Props = {
  idPrefix: string;
  value: Required<TWorkLogRange>;
  onChange: (range: Required<TWorkLogRange>) => void;
  initialChoice?: TRangeChoice;
};

/** A preset range (this week, last week, the last 7 days, this or last month) or a custom one, up to a year. */
export function RangePicker({ idPrefix, value, onChange, initialChoice = "this_week" }: Props) {
  const { t } = useTranslation();
  const [choice, setChoice] = useState<TRangeChoice>(initialChoice);
  const [custom, setCustom] = useState<Required<TWorkLogRange>>(value);
  const problem = choice === "custom" ? rangeProblem(custom) : null;

  const pick = (next: TRangeChoice) => {
    setChoice(next);
    if (next === "custom") {
      setCustom(value);
      return;
    }
    onChange(presetRange(next));
  };

  const editCustom = (patch: Partial<TWorkLogRange>) => {
    const next = { ...custom, ...patch };
    setCustom(next);
    if (!rangeProblem(next)) onChange(next);
  };

  return (
    <div className="flex flex-wrap items-end gap-3">
      <div className="w-48">
        <SelectField<TRangeChoice>
          label={t("time_logs.range.label")}
          size="md"
          width="auto"
          options={[
            ...TIME_RANGE_PRESETS.map((preset) => ({ value: preset, label: t(`time_logs.range.${preset}`) })),
            { value: "custom" as const, label: t("time_logs.range.custom") },
          ]}
          value={choice}
          onValueChange={(next) => next && pick(next)}
        />
      </div>
      {choice === "custom" && (
        <>
          <InputField
            id={`${idPrefix}-from`}
            name="date_from"
            type="date"
            size="md"
            orientation="vertical"
            label={t("time_logs.range.from")}
            value={custom.date_from}
            onChange={(event) => editCustom({ date_from: event.target.value })}
          />
          <InputField
            id={`${idPrefix}-to`}
            name="date_to"
            type="date"
            size="md"
            orientation="vertical"
            label={t("time_logs.range.to")}
            value={custom.date_to}
            error={problem ? t(problem) : undefined}
            onChange={(event) => editCustom({ date_to: event.target.value })}
          />
        </>
      )}
    </div>
  );
}
