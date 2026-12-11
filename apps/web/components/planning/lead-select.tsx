/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { observer } from "mobx-react";
// plane imports
import { SelectField } from "@makeplane/propel/components/select-field";
import { useTranslation } from "@plane/i18n";
// hooks
import { useMember } from "@/hooks/store/use-member";

const NONE = "__none__";

type Props = {
  workspaceSlug: string;
  value: string | null;
  onChange: (userId: string | null) => void;
  disabled?: boolean;
};

/** Picks the lead from the workspace's members (the API accepts only active members), or nobody. */
export const PlanningLeadSelect = observer(function PlanningLeadSelect(props: Props) {
  const { workspaceSlug, value, onChange, disabled } = props;
  const { t } = useTranslation();
  const {
    getUserDetails,
    workspace: { getWorkspaceMemberIds },
  } = useMember();
  const memberIds = getWorkspaceMemberIds(workspaceSlug) ?? [];
  const options = memberIds
    .map((id) => ({ value: id, label: getUserDetails(id)?.display_name ?? "" }))
    .filter((option) => option.label);
  // A lead who is no longer listed stays selectable, so an edit does not drop them.
  if (value && !options.some((option) => option.value === value))
    options.push({ value, label: getUserDetails(value)?.display_name ?? t("planning.fields.unknown_member") });

  return (
    <SelectField<string>
      label={t("planning.fields.lead")}
      size="lg"
      width="auto"
      options={[{ value: NONE, label: t("planning.fields.no_lead") }, ...options]}
      value={value || NONE}
      disabled={disabled}
      onValueChange={(next) => onChange(!next || next === NONE ? null : next)}
    />
  );
});

/** The member's display name, or nothing when unknown. */
export const useMemberName = () => {
  const { getUserDetails } = useMember();
  return (userId: string | null | undefined) => (userId ? (getUserDetails(userId)?.display_name ?? "") : "");
};
