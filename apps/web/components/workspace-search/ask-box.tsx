/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useState } from "react";
import { observer } from "mobx-react";
import Link from "next/link";
import { Button } from "@makeplane/propel/components/button";
import { Input, InputGroup } from "@makeplane/propel/components/input";
import { ThoughtsOutline } from "@makeplane/propel/icons";
import { useTranslation } from "@plane/i18n";
import type { TWorkspaceAskCitation, TWorkspaceSearchFilters } from "@plane/types";
// hooks
import { useWorkspaceSearch } from "@/hooks/store/use-workspace-search";
// store
import { WORKSPACE_ASK_MAX_LENGTH, WORKSPACE_ASK_MIN_LENGTH } from "@/store/workspace-search.store";
// local imports
import { splitAnswer } from "./answer";

function CitationLink({ citation, label }: { citation: TWorkspaceAskCitation | undefined; label: string }) {
  if (!citation?.url) return <sup className="text-caption-sm-regular text-tertiary">{label}</sup>;
  return (
    <Link
      href={citation.url}
      title={citation.title}
      className="mx-0.5 rounded-sm bg-accent-subtle px-1 text-caption-sm-medium text-accent-primary hover:underline"
    >
      {label}
    </Link>
  );
}

/** The answer as plain text, with each `[n]` a link to that source. */
export function AskAnswer({ answer, citations }: { answer: string; citations: TWorkspaceAskCitation[] }) {
  const byNumber = new Map(citations.map((citation) => [citation.n, citation]));
  const parts = splitAnswer(answer, new Set(byNumber.keys()));
  return (
    <p data-testid="workspace-ask-answer" className="text-body-sm-regular break-words whitespace-pre-line text-primary">
      {parts.map((part, index) =>
        part.kind === "text" ? (
          // Parts are replaced whole, never reordered.
          // oxlint-disable-next-line react/no-array-index-key
          <span key={index}>{part.text}</span>
        ) : (
          // oxlint-disable-next-line react/no-array-index-key
          <CitationLink key={index} citation={byNumber.get(part.n)} label={`[${part.n}]`} />
        )
      )}
    </p>
  );
}

type Props = {
  workspaceSlug: string;
  filters: TWorkspaceSearchFilters;
};

/** Ask the workspace: a question, then an AI answer citing only what the asker may read. */
export const WorkspaceAskBox = observer(function WorkspaceAskBox({ workspaceSlug, filters }: Props) {
  const { t } = useTranslation();
  const store = useWorkspaceSearch();
  const [question, setQuestion] = useState("");
  const status = store.statusMap[workspaceSlug];
  const ask = store.ask?.workspaceSlug === workspaceSlug ? store.ask : null;
  const disabled = status ? !status.ask_enabled : false;
  const canAsk = !disabled && question.trim().length >= WORKSPACE_ASK_MIN_LENGTH && !ask?.asking;

  const submit = () => {
    if (canAsk) void store.askQuestion(workspaceSlug, question, filters);
  };

  return (
    <section
      aria-labelledby="workspace-ask-title"
      className="flex flex-col gap-3 rounded-md border border-subtle bg-surface-1 p-4"
    >
      <div className="flex items-center gap-2">
        <ThoughtsOutline className="size-4 text-tertiary" aria-hidden />
        <h2 id="workspace-ask-title" className="text-body-sm-semibold text-primary">
          {t("workspace_search.ask.title")}
        </h2>
      </div>
      {disabled ? (
        <p data-testid="workspace-ask-disabled" className="text-body-sm-regular text-secondary">
          {t("workspace_search.ask.disabled")}
        </p>
      ) : (
        <form
          className="flex items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
        >
          <div className="min-w-0 flex-1">
            <InputGroup size="md">
              <Input
                size="md"
                name="workspace-ask"
                autoComplete="off"
                maxLength={WORKSPACE_ASK_MAX_LENGTH}
                placeholder={t("workspace_search.ask.placeholder")}
                aria-label={t("workspace_search.ask.placeholder")}
                value={question}
                onChange={(event) => setQuestion(event.target.value)}
              />
            </InputGroup>
          </div>
          <Button
            type="submit"
            variant="primary"
            size="md"
            stretch="auto"
            disabled={!canAsk}
            loading={!!ask?.asking}
            label={ask?.asking ? t("workspace_search.ask.asking") : t("workspace_search.ask.submit")}
          />
        </form>
      )}
      {ask?.error && (
        <p role="alert" className="text-body-sm-regular text-danger-primary">
          {t(`workspace_search.ask.errors.${ask.error}`)}
        </p>
      )}
      {ask?.answer && (
        <div className="flex flex-col gap-2">
          <AskAnswer answer={ask.answer.answer} citations={ask.answer.citations} />
          {ask.answer.citations.length > 0 && (
            <div className="flex flex-col gap-1">
              <h3 className="text-caption-md-medium text-tertiary">{t("workspace_search.ask.sources")}</h3>
              <ol className="flex flex-col gap-0.5">
                {ask.answer.citations.map((citation) => (
                  <li key={citation.n} className="flex gap-1.5 text-body-xs-regular text-secondary">
                    <span className="text-tertiary">[{citation.n}]</span>
                    {citation.url ? (
                      <Link href={citation.url} className="truncate hover:underline">
                        {citation.title}
                      </Link>
                    ) : (
                      <span className="truncate">{citation.title}</span>
                    )}
                  </li>
                ))}
              </ol>
            </div>
          )}
          <p className="text-caption-sm-regular text-tertiary">{t("workspace_search.ask.disclaimer")}</p>
        </div>
      )}
    </section>
  );
});
