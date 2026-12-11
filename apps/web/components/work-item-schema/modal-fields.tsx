/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useEffect } from "react";
import { observer } from "mobx-react";
import { useFormContext } from "react-hook-form";
// plane imports
import { SelectField } from "@makeplane/propel/components/select-field";
import { useTranslation } from "@plane/i18n";
import type { TIssue, TWorkItemPropertyInput, TWorkItemPropertyValueMap } from "@plane/types";
// hooks
import { useIssueModal } from "@/hooks/context/use-issue-modal";
import { useWorkItemSchema } from "@/hooks/store/use-work-item-schema";
// local imports
import { activeProperties, defaultInput } from "./helpers";
import { WorkItemPropertyValueInput } from "./property-value-input";

type Props = {
  workspaceSlug: string;
  projectId: string | null | undefined;
  disabled?: boolean;
};

const NONE = "__none__";

/**
 * "Create from template" and the work item type, beside the project picker of the create dialog. The template picker
 * lists the workspace's templates and the project's; picking one fills the form (`handleTemplateChange`). The type
 * picker shows when the project uses work item types.
 */
export const WorkItemModalTypeAndTemplate = observer(function WorkItemModalTypeAndTemplate(props: Props) {
  const { workspaceSlug, projectId, disabled = false } = props;
  const { t } = useTranslation();
  const { setValue, watch } = useFormContext<TIssue>();
  const { workItemTemplateId, setWorkItemTemplateId, isApplyingTemplate } = useIssueModal();
  const {
    fetchProjectFeatures,
    fetchProjectTypes,
    fetchTemplates,
    getProjectTypes,
    getTemplatesForProject,
    isTypesEnabled,
  } = useWorkItemSchema();

  useEffect(() => {
    if (workspaceSlug) fetchTemplates(workspaceSlug).catch(() => undefined);
  }, [workspaceSlug, fetchTemplates]);

  useEffect(() => {
    if (!workspaceSlug || !projectId) return;
    fetchProjectFeatures(workspaceSlug, projectId).catch(() => undefined);
    fetchProjectTypes(workspaceSlug, projectId).catch(() => undefined);
  }, [workspaceSlug, projectId, fetchProjectFeatures, fetchProjectTypes]);

  const templates = getTemplatesForProject(workspaceSlug, projectId);
  const types = (getProjectTypes(projectId) ?? []).filter((type) => type.is_active);
  const typeId = watch("type_id");
  const showTypes = isTypesEnabled(projectId);

  return (
    <>
      {templates.length > 0 && (
        <div className="min-w-36" data-testid="work-item-template-select">
          <SelectField<string>
            aria-label={t("work_item_schema.modal.template")}
            size="md"
            width="auto"
            options={[
              { value: NONE, label: t("work_item_schema.modal.no_template") },
              ...templates.map((template) => ({ value: template.id, label: template.name })),
            ]}
            value={workItemTemplateId ?? NONE}
            disabled={disabled || isApplyingTemplate}
            onValueChange={(next) => setWorkItemTemplateId(!next || next === NONE ? null : next)}
          />
        </div>
      )}
      {showTypes && (
        <div className="min-w-32" data-testid="work-item-type-select">
          <SelectField<string>
            aria-label={t("work_item_schema.modal.type")}
            size="md"
            width="auto"
            options={[
              { value: NONE, label: t("work_item_schema.modal.no_type") },
              ...types.map((type) => ({ value: type.id, label: type.name })),
            ]}
            value={typeId && types.some((type) => type.id === typeId) ? typeId : NONE}
            disabled={disabled || isApplyingTemplate}
            onValueChange={(next) =>
              setValue("type_id", !next || next === NONE ? null : next, { shouldDirty: true, shouldValidate: true })
            }
          />
        </div>
      )}
    </>
  );
});

/**
 * The chosen type's custom properties in the create dialog, starting from each property's default (or the template's
 * value). They are checked before the work item is saved and set on it right after (`IssueModalContext`).
 */
export const WorkItemModalProperties = observer(function WorkItemModalProperties(props: Props) {
  const { workspaceSlug, projectId, disabled = false } = props;
  const { watch } = useFormContext<TIssue>();
  const { issuePropertyValues, setIssuePropertyValues, issuePropertyValueErrors, setIssuePropertyValueErrors } =
    useIssueModal();
  const { fetchTypeProperties, getTypeProperties, isTypesEnabled } = useWorkItemSchema();
  const typeId = watch("type_id");
  const enabled = isTypesEnabled(projectId);
  const properties = enabled && typeId ? activeProperties(getTypeProperties(typeId)) : [];
  const values = issuePropertyValues as TWorkItemPropertyValueMap;
  const errors = issuePropertyValueErrors as Record<string, string>;

  useEffect(() => {
    if (enabled && typeId && projectId) fetchTypeProperties(workspaceSlug, projectId, typeId).catch(() => undefined);
  }, [enabled, typeId, projectId, workspaceSlug, fetchTypeProperties]);

  // A property not set yet starts from its default.
  const missing = properties.filter((property) => !(property.id in values));
  useEffect(() => {
    if (missing.length === 0) return;
    setIssuePropertyValues((current) => {
      const next = { ...current };
      for (const property of missing) if (!(property.id in next)) next[property.id] = defaultInput(property);
      return next;
    });
  }, [missing, setIssuePropertyValues]);

  if (properties.length === 0) return null;

  const change = (propertyId: string, input: TWorkItemPropertyInput) => {
    setIssuePropertyValues((current) => ({ ...current, [propertyId]: input }));
    if (errors[propertyId])
      setIssuePropertyValueErrors((current) => {
        const { [propertyId]: _, ...rest } = current;
        return rest;
      });
  };

  return (
    <div className="grid grid-cols-1 gap-3 px-1 pt-3 sm:grid-cols-2" data-testid="work-item-modal-properties">
      {properties.map((property) => (
        <WorkItemPropertyValueInput
          key={property.id}
          workspaceSlug={workspaceSlug}
          property={property}
          value={(values[property.id] as TWorkItemPropertyInput | undefined) ?? (property.is_multi ? [] : null)}
          onChange={(input) => change(property.id, input)}
          disabled={disabled}
          error={errors[property.id]}
        />
      ))}
    </div>
  );
});
