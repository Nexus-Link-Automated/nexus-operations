/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useEffect, useState } from "react";
import { observer } from "mobx-react";
// plane imports
import { SelectField } from "@makeplane/propel/components/select-field";
import { LayerStackOutline, PropertiesOutline } from "@makeplane/propel/icons";
import { setToast } from "@plane/blocks/toast";
import { useTranslation } from "@plane/i18n";
import type { TIssue, TWorkItemProperty, TWorkItemPropertyInput } from "@plane/types";
// components
import { SidebarPropertyListItem } from "@/components/common/layout/sidebar/property-list-item";
import { IssueDetailSidebarGroup } from "@/components/issues/issue-detail/sidebar-group";
// hooks
import { useIssueDetail } from "@/hooks/store/use-issue-detail";
import { useWorkItemSchema } from "@/hooks/store/use-work-item-schema";
// local imports
import type { TPropertyValueError } from "./helpers";
import { activeProperties, inputFromStored, schemaErrorMessage, validatePropertyValue } from "./helpers";
import { WorkItemPropertyValueInput } from "./property-value-input";
import { useWorkItemSchemaAccess } from "./use-schema-access";

type Props = {
  workspaceSlug: string;
  projectId: string;
  issueId: string;
  /** Changes the work item (its type); the detail page's and peek's own update. */
  updateIssue: (workspaceSlug: string, projectId: string, issueId: string, data: Partial<TIssue>) => Promise<void>;
  disabled: boolean;
};

const NO_TYPE = "__none__";

/**
 * The work item's type and its custom property values, in the detail page and peek sidebar. Shown when the project
 * uses work item types. Project members change them (a value is saved as it is chosen, or when a typed value loses
 * focus); guests read them.
 */
export const WorkItemPropertiesPanel = observer(function WorkItemPropertiesPanel(props: Props) {
  const { workspaceSlug, projectId, issueId, updateIssue, disabled } = props;
  const { t } = useTranslation();
  const {
    issue: { getIssueById },
  } = useIssueDetail();
  const {
    fetchProjectFeatures,
    fetchProjectTypes,
    fetchTypeProperties,
    fetchValues,
    getProjectTypes,
    getTypeProperties,
    getValues,
    isTypesEnabled,
    setValue,
  } = useWorkItemSchema();
  const { canEditValues } = useWorkItemSchemaAccess(workspaceSlug, projectId);
  const [errors, setErrors] = useState<Record<string, TPropertyValueError | string>>({});
  const [loadFailed, setLoadFailed] = useState(false);

  const issue = getIssueById(issueId);
  const typeId = issue?.type_id ?? null;
  const enabled = isTypesEnabled(projectId);

  useEffect(() => {
    if (!workspaceSlug || !projectId) return;
    Promise.all([fetchProjectFeatures(workspaceSlug, projectId), fetchProjectTypes(workspaceSlug, projectId)]).catch(
      () => setLoadFailed(true)
    );
  }, [workspaceSlug, projectId, fetchProjectFeatures, fetchProjectTypes]);

  useEffect(() => {
    if (!enabled || !typeId) return;
    setLoadFailed(false);
    Promise.all([
      fetchTypeProperties(workspaceSlug, projectId, typeId),
      fetchValues(workspaceSlug, projectId, issueId),
    ]).catch(() => setLoadFailed(true));
  }, [enabled, typeId, workspaceSlug, projectId, issueId, fetchTypeProperties, fetchValues]);

  if (!issue || !enabled) return null;

  const types = (getProjectTypes(projectId) ?? []).filter((type) => type.is_active || type.id === typeId);
  const properties = activeProperties(typeId ? getTypeProperties(typeId) : undefined);
  const stored = getValues(issueId) ?? {};
  const readOnly = disabled || !canEditValues;

  const changeType = async (next: string | null) => {
    const value = next === NO_TYPE ? null : next;
    if (value === typeId) return;
    try {
      await updateIssue(workspaceSlug, projectId, issueId, { type_id: value });
    } catch (error) {
      setToast({
        type: "error",
        title: t("work_item_schema.panel.change_type_failed"),
        message: schemaErrorMessage(t, error),
      });
    }
  };

  const changeValue = async (property: TWorkItemProperty, input: TWorkItemPropertyInput) => {
    const invalid = validatePropertyValue(property, input);
    setErrors((current) => {
      const { [property.id]: _, ...rest } = current;
      return invalid ? { ...rest, [property.id]: invalid } : rest;
    });
    if (invalid) return;
    try {
      await setValue(workspaceSlug, projectId, issueId, property, input);
    } catch (error) {
      const message = schemaErrorMessage(t, error);
      setErrors((current) => ({ ...current, [property.id]: message }));
      setToast({ type: "error", title: t("work_item_schema.value.save_failed"), message });
    }
  };

  return (
    <IssueDetailSidebarGroup label={t("work_item_schema.panel.title")}>
      <SidebarPropertyListItem icon={LayerStackOutline} label={t("work_item_schema.panel.type")}>
        <SelectField<string>
          aria-label={t("work_item_schema.panel.type")}
          size="md"
          width="auto"
          options={[
            { value: NO_TYPE, label: t("work_item_schema.panel.no_type") },
            ...types.map((type) => ({ value: type.id, label: type.name })),
          ]}
          value={typeId ?? NO_TYPE}
          disabled={readOnly}
          onValueChange={(next) => void changeType(next)}
        />
      </SidebarPropertyListItem>
      {loadFailed && (
        <p className="text-caption-md-regular text-danger-primary">{t("work_item_schema.panel.load_failed")}</p>
      )}
      {properties.map((property) => (
        <SidebarPropertyListItem
          key={property.id}
          icon={PropertiesOutline}
          label={property.is_required ? `${property.display_name} *` : property.display_name}
        >
          <div className="w-full" data-testid={`work-item-property-${property.id}`}>
            <WorkItemPropertyValueInput
              workspaceSlug={workspaceSlug}
              property={property}
              value={inputFromStored(property, stored[property.id])}
              onChange={(input) => void changeValue(property, input)}
              disabled={readOnly}
              error={errors[property.id]}
              compact
            />
          </div>
        </SidebarPropertyListItem>
      ))}
    </IssueDetailSidebarGroup>
  );
});
