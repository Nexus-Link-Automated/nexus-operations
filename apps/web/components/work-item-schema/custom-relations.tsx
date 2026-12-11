/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useEffect, useState } from "react";
import { observer } from "mobx-react";
import Link from "next/link";
// plane imports
import { Icon } from "@makeplane/propel/components/icon";
import { IconButton } from "@makeplane/propel/components/icon-button";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@makeplane/propel/components/menu";
import { AddOutline, CloseOutline, RelationsOutline } from "@makeplane/propel/icons";
import { EntityDetailWidgetSection } from "@plane/blocks/entity-detail";
import { setToast } from "@plane/blocks/toast";
import { useTranslation } from "@plane/i18n";
import type { ISearchIssueResponse } from "@plane/types";
// components
import { ExistingIssuesListModal } from "@/components/core/modals/existing-issues-list-modal";
// hooks
import { useWorkItemSchema } from "@/hooks/store/use-work-item-schema";
// local imports
import type { TRelationChoice } from "./helpers";
import { relationChoices, schemaErrorMessage } from "./helpers";
import { useWorkItemSchemaAccess } from "./use-schema-access";

type Props = {
  workspaceSlug: string;
  projectId: string;
  issueId: string;
  disabled?: boolean;
};

/**
 * The work item's relations of the workspace's own relation definitions ("implements", "implemented by", ...), below
 * the built-in relations. Project members add and remove them; the section shows once the workspace has a definition.
 */
export const CustomRelationsSection = observer(function CustomRelationsSection(props: Props) {
  const { workspaceSlug, projectId, issueId, disabled = false } = props;
  const { t } = useTranslation();
  const {
    addRelation,
    fetchRelationDefinitions,
    fetchRelations,
    getCustomRelationDefinitions,
    relations,
    removeRelation,
  } = useWorkItemSchema();
  const { canEditValues } = useWorkItemSchemaAccess(workspaceSlug, projectId);
  const [isOpen, setIsOpen] = useState(true);
  const [adding, setAdding] = useState<TRelationChoice | null>(null);

  useEffect(() => {
    if (workspaceSlug) fetchRelationDefinitions(workspaceSlug).catch(() => undefined);
  }, [workspaceSlug, fetchRelationDefinitions]);

  const definitions = getCustomRelationDefinitions(workspaceSlug);
  const hasDefinitions = definitions.length > 0;

  useEffect(() => {
    if (hasDefinitions) fetchRelations(workspaceSlug, projectId, issueId).catch(() => undefined);
  }, [hasDefinitions, workspaceSlug, projectId, issueId, fetchRelations]);

  if (!hasDefinitions) return null;

  const customIds = new Set(definitions.map((d) => d.id));
  const groups = Object.entries(relations[issueId] ?? {})
    .map(([label, items]) => [label, items.filter((item) => customIds.has(item.relation_definition_id ?? ""))] as const)
    .filter(([, items]) => items.length > 0);
  const count = groups.reduce((total, [, items]) => total + items.length, 0);
  const canEdit = canEditValues && !disabled;

  const handleAdd = async (picked: ISearchIssueResponse[]) => {
    if (!adding || picked.length === 0) return;
    try {
      await addRelation(workspaceSlug, projectId, issueId, {
        definitionId: adding.definition.id,
        label: adding.label,
        workItemIds: picked.map((item) => item.id),
      });
      setToast({ type: "success", title: t("work_item_schema.relations_widget.added") });
    } catch (error) {
      setToast({
        type: "error",
        title: t("work_item_schema.relations_widget.add_failed"),
        message: schemaErrorMessage(t, error),
      });
    }
  };

  const handleRemove = async (relatedId: string, definitionId: string) => {
    try {
      await removeRelation(workspaceSlug, projectId, issueId, relatedId, definitionId);
    } catch (error) {
      setToast({
        type: "error",
        title: t("work_item_schema.relations_widget.remove_failed"),
        message: schemaErrorMessage(t, error),
      });
    }
  };

  return (
    <>
      <EntityDetailWidgetSection
        title={t("work_item_schema.relations_widget.title")}
        count={count}
        isOpen={isOpen}
        onToggle={() => setIsOpen((open) => !open)}
        actions={
          canEdit ? (
            <Menu>
              <MenuTrigger
                render={
                  <IconButton
                    variant="ghost"
                    size="xs"
                    aria-label={t("work_item_schema.relations_widget.add")}
                    icon={<Icon icon={AddOutline} />}
                  />
                }
              />
              <MenuContent side="bottom" align="start">
                {relationChoices(definitions).map((choice) => (
                  <MenuItem
                    key={`${choice.definition.id}:${choice.label}`}
                    icon={<Icon icon={RelationsOutline} />}
                    label={choice.label}
                    onClick={() => setAdding(choice)}
                  />
                ))}
              </MenuContent>
            </Menu>
          ) : undefined
        }
      >
        {count === 0 ? (
          <p className="px-2 py-1 text-caption-md-regular text-tertiary">
            {t("work_item_schema.relations_widget.empty")}
          </p>
        ) : (
          <div className="flex flex-col gap-3" data-testid="custom-relations">
            {groups.map(([label, items]) => (
              <div key={label} className="flex flex-col gap-1">
                <span className="text-caption-md-semibold text-secondary">{label}</span>
                <ul className="flex flex-col gap-1">
                  {items.map((item) => {
                    const identifier = item.project_identifier
                      ? `${item.project_identifier}-${item.sequence_id}`
                      : String(item.sequence_id);
                    return (
                      <li
                        key={`${item.id}:${item.relation_definition_id}`}
                        className="flex items-center gap-2 rounded-md px-2 py-1 hover:bg-layer-transparent-hover"
                      >
                        <Link
                          href={`/${workspaceSlug}/browse/${identifier}/`}
                          className="flex min-w-0 grow items-center gap-2 text-body-xs-regular text-primary"
                        >
                          <span className="shrink-0 text-tertiary">{identifier}</span>
                          <span className="truncate">{item.name}</span>
                        </Link>
                        {canEdit && item.relation_definition_id && (
                          <IconButton
                            variant="ghost"
                            size="sm"
                            icon={<Icon icon={CloseOutline} />}
                            aria-label={t("work_item_schema.relations_widget.remove", { name: item.name })}
                            onClick={() => void handleRemove(item.id, item.relation_definition_id ?? "")}
                          />
                        )}
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))}
          </div>
        )}
      </EntityDetailWidgetSection>
      {adding && (
        <ExistingIssuesListModal
          workspaceSlug={workspaceSlug}
          projectId={projectId}
          isOpen
          handleClose={() => setAdding(null)}
          searchParams={{}}
          shouldHideIssue={(item) => item.id === issueId}
          handleOnSubmit={handleAdd}
          workspaceLevelToggle
        />
      )}
    </>
  );
});
