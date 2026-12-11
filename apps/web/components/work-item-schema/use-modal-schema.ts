/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useCallback, useState } from "react";
// plane imports
import { DEFAULT_WORK_ITEM_FORM_VALUES } from "@plane/constants";
import { setToast } from "@plane/blocks/toast";
import { useTranslation } from "@plane/i18n";
import type { TIssue, TIssuePropertyValueErrors, TIssuePropertyValues, TWorkItemPropertyValueMap } from "@plane/types";
// components
import type {
  TCreateUpdatePropertyValuesProps,
  THandleTemplateChangeProps,
  TPropertyValuesValidationProps,
} from "@/components/issues/issue-modal/context/issue-modal-context";
// hooks
import { useLabel } from "@/hooks/store/use-label";
import { useMember } from "@/hooks/store/use-member";
import { useProjectState } from "@/hooks/store/use-project-state";
import { useWorkItemSchema } from "@/hooks/store/use-work-item-schema";
// local imports
import { activeProperties, templatePrefill, validatePropertyValues } from "./helpers";

/**
 * The create dialog's work item type, template and custom property state, behind `IssueModalContext`: which template
 * was applied, the custom property values typed so far and their errors, and the hooks the form calls (validate before
 * saving, save the values once the work item exists, apply a template).
 */
export const useModalSchema = () => {
  const { t } = useTranslation();
  const schema = useWorkItemSchema();
  const { getProjectLabelIds } = useLabel();
  const {
    project: { getProjectMemberIds },
  } = useMember();
  const { getProjectStateIds } = useProjectState();
  const [workItemTemplateId, setWorkItemTemplateId] = useState<string | null>(null);
  const [isApplyingTemplate, setIsApplyingTemplate] = useState(false);
  // Property id → its input (a `TWorkItemPropertyInput`), and property id → its error.
  const [issuePropertyValues, setIssuePropertyValues] = useState<TIssuePropertyValues>({});
  const [issuePropertyValueErrors, setIssuePropertyValueErrors] = useState<TIssuePropertyValueErrors>({});
  const inputs = issuePropertyValues as TWorkItemPropertyValueMap;

  /** The type a new work item in the project starts with: the project's default type, when it has one. */
  const getIssueTypeIdOnProjectChange = useCallback(
    (projectId: string) =>
      schema.isTypesEnabled(projectId)
        ? (schema.getProjectTypes(projectId)?.find((type) => type.is_default && type.is_active)?.id ?? null)
        : null,
    [schema]
  );

  const typePropertiesOf = useCallback(
    (projectId: string | null | undefined, typeId: string | null | undefined) =>
      projectId && typeId && schema.isTypesEnabled(projectId) ? activeProperties(schema.getTypeProperties(typeId)) : [],
    [schema]
  );

  /** The number of custom property fields the dialog shows. */
  const getActiveAdditionalPropertiesLength = useCallback(
    ({ projectId, watch }: { projectId: string | null; watch: TPropertyValuesValidationProps["watch"] }) =>
      typePropertiesOf(projectId, watch("type_id")).length,
    [typePropertiesOf]
  );

  /**
   * Checks the custom property values as the API will; shows the errors and answers whether all are valid. Only a new
   * work item is checked: the edit dialog shows no property fields (values change in the sidebar), and a draft keeps
   * none, so checking them there would refuse the save with no field to show why.
   */
  const handlePropertyValuesValidation = useCallback(
    ({ projectId, watch, isDraft }: TPropertyValuesValidationProps) => {
      if (isDraft || watch("id")) {
        setIssuePropertyValueErrors({});
        return true;
      }
      const errors = validatePropertyValues(typePropertiesOf(projectId, watch("type_id")), inputs);
      setIssuePropertyValueErrors(errors);
      return Object.keys(errors).length === 0;
    },
    [typePropertiesOf, inputs]
  );

  /**
   * Saves the typed values on the work item just created. Drafts keep none (a draft is not a work item yet), and an
   * edit changes values in the sidebar instead. A refused value is reported; the work item stays.
   */
  const handleCreateUpdatePropertyValues = useCallback(
    async ({ issueId, projectId, workspaceSlug, issueTypeId, isDraft }: TCreateUpdatePropertyValuesProps) => {
      const properties = typePropertiesOf(projectId, issueTypeId);
      if (isDraft || properties.length === 0 || Object.keys(inputs).length === 0) return;
      const failures = await schema.saveValues(workspaceSlug, projectId, issueId, properties, inputs);
      const failed = properties.filter((property) => failures[property.id]);
      if (failed.length > 0) {
        setToast({
          type: "warning",
          title: t("work_item_schema.modal.values_failed"),
          message: failed.map((property) => `${property.display_name}: ${failures[property.id].message}`).join("\n"),
        });
      }
      setIssuePropertyValues({});
      setIssuePropertyValueErrors({});
    },
    [schema, typePropertiesOf, inputs, t]
  );

  /** Fills the form from the chosen template: its fields, its type and that type's custom property values. */
  const handleTemplateChange = useCallback(
    async ({ workspaceSlug, reset, editorRef, projectId }: THandleTemplateChangeProps) => {
      if (!workItemTemplateId || !projectId) return;
      const template = (schema.workspaceTemplates[workspaceSlug] ?? []).find((tpl) => tpl.id === workItemTemplateId);
      if (!template) return;
      setIsApplyingTemplate(true);
      try {
        const prefill = templatePrefill(template, {
          projectTypes: schema.isTypesEnabled(projectId) ? (schema.getProjectTypes(projectId) ?? []) : [],
          labelIds: getProjectLabelIds(projectId) ?? [],
          memberIds: getProjectMemberIds(projectId, false) ?? [],
          stateIds: getProjectStateIds(projectId) ?? [],
        });
        const form: Partial<TIssue> = { ...DEFAULT_WORK_ITEM_FORM_VALUES, project_id: projectId, ...prefill.form };
        reset(form);
        editorRef.current?.setEditorValue(form.description_html || "<p></p>");
        if (prefill.typeId) await schema.fetchTypeProperties(workspaceSlug, projectId, prefill.typeId);
        setIssuePropertyValues(prefill.properties);
        setIssuePropertyValueErrors({});
      } catch {
        setToast({ type: "error", title: t("work_item_schema.modal.template_failed") });
      } finally {
        setIsApplyingTemplate(false);
      }
    },
    [schema, workItemTemplateId, getProjectLabelIds, getProjectMemberIds, getProjectStateIds, t]
  );

  return {
    workItemTemplateId,
    setWorkItemTemplateId,
    isApplyingTemplate,
    setIsApplyingTemplate,
    issuePropertyValues,
    setIssuePropertyValues,
    issuePropertyValueErrors,
    setIssuePropertyValueErrors,
    getIssueTypeIdOnProjectChange,
    getActiveAdditionalPropertiesLength,
    handlePropertyValuesValidation,
    handleCreateUpdatePropertyValues,
    handleTemplateChange,
  };
};
