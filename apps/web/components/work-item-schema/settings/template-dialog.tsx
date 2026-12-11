/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useEffect, useState } from "react";
import { observer } from "mobx-react";
// plane imports
import { InputField } from "@makeplane/propel/components/input-field";
import { SelectField } from "@makeplane/propel/components/select-field";
import { TextAreaField } from "@makeplane/propel/components/text-area-field";
import { ISSUE_PRIORITIES } from "@plane/constants";
import { setToast } from "@plane/blocks/toast";
import { useTranslation } from "@plane/i18n";
import type { TWorkItemPropertyInput, TWorkItemPropertyValueMap, TWorkItemTemplate } from "@plane/types";
// hooks
import { useLabel } from "@/hooks/store/use-label";
import { useMember } from "@/hooks/store/use-member";
import { useProjectState } from "@/hooks/store/use-project-state";
import { useWorkItemSchema } from "@/hooks/store/use-work-item-schema";
// local imports
import {
  activeProperties,
  htmlToText,
  isEmptyInput,
  schemaErrorMessage,
  textToHtml,
  toApiValue,
  validatePropertyValue,
} from "../helpers";
import { WorkItemPropertyValueInput } from "../property-value-input";
import { SchemaFormDialog } from "./form-dialog";

type Props = {
  workspaceSlug: string;
  projectId: string;
  /** Edits this template; creates one when left out. */
  template?: TWorkItemTemplate;
  /** Whether the user may make a workspace template (workspace admins). */
  canCreateWorkspaceTemplate: boolean;
  /** Whether the user may make a project template (project admins). */
  canCreateProjectTemplate: boolean;
  onClose: () => void;
};

const NONE = "__none__";
type TScope = "project" | "workspace";

/**
 * Creates or edits a work item template: its name and summary, where it is offered (this project or every project),
 * and the work item it creates: title, description, priority, state, labels, assignees, type and custom properties.
 */
export const WorkItemTemplateFormDialog = observer(function WorkItemTemplateFormDialog(props: Props) {
  const { workspaceSlug, projectId, template, canCreateWorkspaceTemplate, canCreateProjectTemplate, onClose } = props;
  const { t } = useTranslation();
  const schema = useWorkItemSchema();
  const { getProjectLabels, fetchProjectLabels } = useLabel();
  const {
    getUserDetails,
    project: { getProjectMemberIds, fetchProjectMembers },
  } = useMember();
  const { getProjectStates, fetchProjectStates } = useProjectState();
  const data = template?.template_data ?? {};
  const [name, setName] = useState(template?.name ?? "");
  const [summary, setSummary] = useState(template?.short_description || template?.description || "");
  const [scope, setScope] = useState<TScope>(
    template ? (template.project ? "project" : "workspace") : canCreateProjectTemplate ? "project" : "workspace"
  );
  const [title, setTitle] = useState(data.name ?? "");
  const [description, setDescription] = useState(htmlToText(data.description_html ?? ""));
  const [priority, setPriority] = useState(data.priority ?? "none");
  const [stateId, setStateId] = useState<string | null>(data.state_id ?? null);
  const [labelIds, setLabelIds] = useState<string[]>(data.label_ids ?? []);
  const [assigneeIds, setAssigneeIds] = useState<string[]>(data.assignee_ids ?? []);
  const [typeId, setTypeId] = useState<string | null>(data.type_id ?? null);
  const [values, setValues] = useState<TWorkItemPropertyValueMap>(data.properties ?? {});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | undefined>();
  const [isSubmitting, setIsSubmitting] = useState(false);

  const typesEnabled = schema.isTypesEnabled(projectId);
  const types = (schema.getProjectTypes(projectId) ?? []).filter((type) => type.is_active || type.id === typeId);
  const properties = typesEnabled && typeId ? activeProperties(schema.getTypeProperties(typeId)) : [];
  // A project template is tied to this project's labels, states and members; a workspace one is offered everywhere,
  // so only what every project shares is kept when it is applied (ids that do not exist there are dropped).
  const labels = getProjectLabels(projectId) ?? [];
  const states = getProjectStates(projectId) ?? [];
  const memberIds = getProjectMemberIds(projectId, false) ?? [];

  // The settings pages do not load these; the work item screens do.
  useEffect(() => {
    fetchProjectLabels(workspaceSlug, projectId).catch(() => undefined);
    fetchProjectStates(workspaceSlug, projectId).catch(() => undefined);
    fetchProjectMembers(workspaceSlug, projectId).catch(() => undefined);
  }, [workspaceSlug, projectId, fetchProjectLabels, fetchProjectStates, fetchProjectMembers]);

  useEffect(() => {
    if (typesEnabled && typeId) schema.fetchTypeProperties(workspaceSlug, projectId, typeId).catch(() => undefined);
  }, [typesEnabled, typeId, workspaceSlug, projectId, schema]);

  const submit = async () => {
    const found: Record<string, string> = {};
    if (!name.trim()) found.name = t("work_item_schema.settings.template_form.name_required");
    for (const property of properties) {
      const input = values[property.id];
      // A template may leave a required property empty: the create dialog asks for it.
      const invalid = isEmptyInput(input) ? null : validatePropertyValue(property, input);
      if (invalid) found[property.id] = t(`work_item_schema.value.errors.${invalid}`);
    }
    setErrors(found);
    if (Object.keys(found).length > 0) return;
    setError(undefined);
    setIsSubmitting(true);
    const propertyValues: TWorkItemPropertyValueMap = {};
    for (const property of properties) {
      const input = values[property.id];
      if (!isEmptyInput(input)) propertyValues[property.id] = toApiValue(property, input as TWorkItemPropertyInput);
    }
    const payload = {
      name: name.trim(),
      short_description: summary,
      // Every key is sent, so a cleared field replaces what the template had (updates merge key by key).
      template_data: {
        name: title,
        description_html: textToHtml(description),
        priority,
        state_id: stateId,
        label_ids: labelIds,
        assignee_ids: assigneeIds,
        type_id: typeId,
        properties: propertyValues,
      },
    };
    try {
      if (template) await schema.updateTemplate(workspaceSlug, template.project, template.id, payload);
      else await schema.createTemplate(workspaceSlug, scope === "project" ? projectId : null, payload);
      setToast({
        type: "success",
        title: t(
          template
            ? "work_item_schema.settings.template_form.saved_toast"
            : "work_item_schema.settings.template_form.created_toast"
        ),
      });
      onClose();
    } catch (caught) {
      setError(schemaErrorMessage(t, caught));
    } finally {
      setIsSubmitting(false);
    }
  };

  const scopes: TScope[] = [
    ...(canCreateProjectTemplate ? (["project"] as const) : []),
    ...(canCreateWorkspaceTemplate ? (["workspace"] as const) : []),
  ];

  return (
    <SchemaFormDialog
      id="work-item-template-form"
      title={t(
        template
          ? "work_item_schema.settings.template_form.edit_title"
          : "work_item_schema.settings.template_form.create_title"
      )}
      submitLabel={t(
        template ? "work_item_schema.settings.template_form.save" : "work_item_schema.settings.template_form.create"
      )}
      isSubmitting={isSubmitting}
      error={error}
      onSubmit={() => void submit()}
      onClose={onClose}
    >
      <InputField
        id="work-item-template-name"
        name="name"
        size="lg"
        orientation="vertical"
        label={t("work_item_schema.settings.template_form.name")}
        required
        maxLength={255}
        value={name}
        onChange={(event) => setName(event.target.value)}
        {...(errors.name ? { error: errors.name } : {})}
      />
      <InputField
        id="work-item-template-summary"
        name="summary"
        size="lg"
        orientation="vertical"
        label={t("work_item_schema.settings.template_form.summary")}
        placeholder={t("work_item_schema.settings.template_form.summary_placeholder")}
        value={summary}
        onChange={(event) => setSummary(event.target.value)}
      />
      {!template && scopes.length > 1 && (
        <SelectField<TScope>
          label={t("work_item_schema.settings.template_form.scope")}
          size="lg"
          width="auto"
          options={scopes.map((value) => ({
            value,
            label: t(`work_item_schema.settings.templates.scope_${value}`),
          }))}
          value={scope}
          onValueChange={(next) => next && setScope(next)}
        />
      )}

      <h4 className="pt-2 text-body-sm-medium text-primary">
        {t("work_item_schema.settings.template_form.work_item")}
      </h4>
      <InputField
        id="work-item-template-title"
        name="work_item_name"
        size="lg"
        orientation="vertical"
        label={t("work_item_schema.settings.template_form.work_item_name")}
        maxLength={255}
        value={title}
        onChange={(event) => setTitle(event.target.value)}
      />
      <TextAreaField
        id="work-item-template-description"
        name="work_item_description"
        size="lg"
        label={t("work_item_schema.settings.template_form.work_item_description")}
        value={description}
        onChange={(event) => setDescription(event.target.value)}
      />
      <SelectField<string>
        label={t("work_item_schema.settings.template_form.priority")}
        size="lg"
        width="auto"
        options={[
          { value: "none", label: t("none") },
          ...ISSUE_PRIORITIES.filter((p) => p.key !== "none").map((p) => ({ value: p.key, label: t(p.key) })),
        ]}
        value={priority}
        onValueChange={(next) => setPriority(next ?? "none")}
      />
      <SelectField<string>
        label={t("work_item_schema.settings.template_form.state")}
        size="lg"
        width="auto"
        options={[
          { value: NONE, label: t("work_item_schema.settings.template_form.none") },
          ...states.map((state) => ({ value: state.id, label: state.name })),
        ]}
        value={stateId && states.some((s) => s.id === stateId) ? stateId : NONE}
        onValueChange={(next) => setStateId(!next || next === NONE ? null : next)}
      />
      <SelectField<string, true>
        label={t("work_item_schema.settings.template_form.labels")}
        size="lg"
        width="auto"
        multiple
        placeholder={t("work_item_schema.settings.template_form.none")}
        options={labels.map((label) => ({ value: label.id, label: label.name }))}
        value={labelIds.filter((id) => labels.some((label) => label.id === id))}
        onValueChange={(next) => setLabelIds(next ?? [])}
      />
      <SelectField<string, true>
        label={t("work_item_schema.settings.template_form.assignees")}
        size="lg"
        width="auto"
        multiple
        placeholder={t("work_item_schema.settings.template_form.none")}
        options={memberIds.map((id) => ({ value: id, label: getUserDetails(id)?.display_name ?? id }))}
        value={assigneeIds.filter((id) => memberIds.includes(id))}
        onValueChange={(next) => setAssigneeIds(next ?? [])}
      />
      {typesEnabled && (
        <SelectField<string>
          label={t("work_item_schema.settings.template_form.type")}
          size="lg"
          width="auto"
          options={[
            { value: NONE, label: t("work_item_schema.settings.template_form.none") },
            ...types.map((type) => ({ value: type.id, label: type.name })),
          ]}
          value={typeId ?? NONE}
          onValueChange={(next) => setTypeId(!next || next === NONE ? null : next)}
        />
      )}
      {properties.map((property) => (
        <WorkItemPropertyValueInput
          key={property.id}
          workspaceSlug={workspaceSlug}
          property={{ ...property, is_required: false }}
          value={values[property.id] ?? (property.is_multi ? [] : null)}
          onChange={(input) => setValues((current) => ({ ...current, [property.id]: input }))}
          error={errors[property.id]}
        />
      ))}
    </SchemaFormDialog>
  );
});
