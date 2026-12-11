/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useEffect, useMemo, useState } from "react";
import { observer } from "mobx-react";
// plane imports
import { Button } from "@makeplane/propel/components/button";
import { InputField } from "@makeplane/propel/components/input-field";
import { SelectField } from "@makeplane/propel/components/select-field";
import { setToast } from "@plane/blocks/toast";
import { useTranslation } from "@plane/i18n";
import type { TUsageCap, TUsageCapInput } from "@plane/types";
// hooks
import { useMember } from "@/hooks/store/use-member";
import { useUsage } from "@/hooks/store/use-usage";
// local imports
import { codingErrorMessage, codingFieldErrors } from "../coding-jobs/helpers";
import { formatCost, formatTokens, parseLimit } from "./helpers";

const WORKSPACE = "workspace";
const EVERYONE = "everyone";

type TForm = { target: string; tokens: string; cost: string; jobs: string };
const EMPTY_FORM: TForm = { target: EVERYONE, tokens: "", cost: "", jobs: "" };

/** Which cap a target picks: the workspace's, everyone's default, or one member's own. */
const capFor = (caps: TUsageCap[], target: string) =>
  caps.find((cap) =>
    target === WORKSPACE
      ? cap.scope === "workspace"
      : target === EVERYONE
        ? cap.scope === "member" && !cap.member
        : cap.member === target
  );

const formFor = (cap: TUsageCap | undefined, target: string): TForm => ({
  target,
  tokens: cap?.max_tokens != null ? String(cap.max_tokens) : "",
  cost: cap?.max_cost_usd != null ? String(cap.max_cost_usd) : "",
  jobs: cap?.max_coding_jobs != null ? String(cap.max_coding_jobs) : "",
});

/**
 * Workspace settings → Usage → Monthly caps, for workspace admins. A cap is for the whole workspace, the default for
 * every member (bots included: each counts against its own), or one member's own instead of the default. Each limit
 * (tokens, estimated cost, coding jobs) is optional; empty is no limit. Starting a job or an agent turn over a cap is
 * refused; caps are checked at the start, never mid-run.
 */
export const UsageCapsEditor = observer(function UsageCapsEditor({ workspaceSlug }: { workspaceSlug: string }) {
  const { t } = useTranslation();
  const { caps: capsMap, fetchCaps, setCap, removeCap } = useUsage();
  const {
    workspace: { workspaceMemberIds, getWorkspaceMemberDetails },
  } = useMember();
  const [loadFailed, setLoadFailed] = useState(false);
  const [form, setForm] = useState<TForm>(EMPTY_FORM);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  // Whether the admin has picked a target or typed a limit. Until then the form follows the loaded caps, so it shows
  // the existing default cap's limits rather than empty fields that a save would turn into "no limit".
  const [touched, setTouched] = useState(false);
  const caps = capsMap[workspaceSlug];

  useEffect(() => {
    fetchCaps(workspaceSlug)
      .then(() => setLoadFailed(false))
      .catch(() => setLoadFailed(true));
  }, [fetchCaps, workspaceSlug]);

  useEffect(() => {
    if (caps && !touched) setForm((current) => formFor(capFor(caps, current.target), current.target));
  }, [caps, touched]);

  const edit = (changes: Partial<TForm>) => {
    setTouched(true);
    setForm((current) => ({ ...current, ...changes }));
  };

  const members = useMemo(
    () =>
      (workspaceMemberIds ?? [])
        .map((id) => getWorkspaceMemberDetails(id))
        .filter((member): member is NonNullable<typeof member> => !!member?.member)
        .map((member) => ({ value: member.member.id, label: member.member.display_name })),
    [workspaceMemberIds, getWorkspaceMemberDetails]
  );

  const targetLabel = (cap: TUsageCap) =>
    cap.scope === "workspace"
      ? t("usage.caps.scope.workspace")
      : cap.member
        ? cap.member_name || t("usage.unknown")
        : t("usage.caps.scope.everyone");

  const pick = (target: string) => {
    setTouched(true);
    setErrors({});
    setForm(formFor(capFor(caps ?? [], target), target));
  };

  const save = async () => {
    const tokens = parseLimit(form.tokens);
    const cost = parseLimit(form.cost, true);
    const jobs = parseLimit(form.jobs);
    const invalid: Record<string, string> = {};
    if (tokens === undefined) invalid.max_tokens = t("usage.caps.invalid_number");
    if (cost === undefined) invalid.max_cost_usd = t("usage.caps.invalid_cost");
    if (jobs === undefined) invalid.max_coding_jobs = t("usage.caps.invalid_number");
    if (!Object.keys(invalid).length && tokens === null && cost === null && jobs === null) {
      invalid.max_tokens = t("usage.caps.need_one");
    }
    setErrors(invalid);
    if (Object.keys(invalid).length) return;
    const data: TUsageCapInput = {
      scope: form.target === WORKSPACE ? "workspace" : "member",
      member: form.target === WORKSPACE || form.target === EVERYONE ? null : form.target,
      max_tokens: tokens ?? null,
      max_cost_usd: cost ?? null,
      max_coding_jobs: jobs ?? null,
    };
    setBusy(true);
    try {
      await setCap(workspaceSlug, data);
      setToast({ type: "success", title: t("usage.caps.saved") });
    } catch (caught) {
      setErrors(codingFieldErrors(caught));
      setToast({ type: "error", title: t("usage.caps.save_failed"), message: codingErrorMessage(t, caught) });
    } finally {
      setBusy(false);
    }
  };

  const remove = async (cap: TUsageCap) => {
    setBusy(true);
    try {
      await removeCap(workspaceSlug, cap.id);
      setToast({ type: "success", title: t("usage.caps.removed") });
      if (capFor([cap], form.target)) setForm(formFor(undefined, form.target));
    } catch (caught) {
      setToast({ type: "error", title: t("usage.caps.remove_failed"), message: codingErrorMessage(t, caught) });
    } finally {
      setBusy(false);
    }
  };

  const limits = (cap: TUsageCap) =>
    [
      cap.max_tokens != null ? t("usage.caps.limit_tokens", { value: formatTokens(cap.max_tokens) }) : null,
      cap.max_cost_usd != null ? t("usage.caps.limit_cost", { value: formatCost(cap.max_cost_usd) }) : null,
      cap.max_coding_jobs != null ? t("usage.caps.limit_jobs", { value: cap.max_coding_jobs }) : null,
    ]
      .filter(Boolean)
      .join(" · ");

  return (
    <section className="flex flex-col gap-4" aria-labelledby="usage-caps-title" data-testid="usage-caps">
      <div className="flex flex-col gap-1">
        <h3 id="usage-caps-title" className="text-h6-medium text-primary">
          {t("usage.caps.title")}
        </h3>
        <p className="text-caption-md-regular text-tertiary">{t("usage.caps.description")}</p>
      </div>
      {loadFailed && <p className="text-caption-md-regular text-danger-primary">{t("usage.load_failed")}</p>}
      {caps && caps.length === 0 && <p className="text-caption-md-regular text-tertiary">{t("usage.caps.empty")}</p>}
      {caps && caps.length > 0 && (
        <ul className="flex flex-col divide-y divide-subtle rounded-md border border-subtle">
          {caps.map((cap) => (
            <li key={cap.id} className="flex items-center justify-between gap-3 px-3 py-2" data-testid="usage-cap">
              <button
                type="button"
                className="flex min-w-0 flex-col text-left"
                onClick={() => pick(cap.scope === "workspace" ? WORKSPACE : (cap.member ?? EVERYONE))}
              >
                <span className="truncate text-body-xs-medium text-primary">{targetLabel(cap)}</span>
                <span className="truncate text-caption-sm-regular text-tertiary">{limits(cap)}</span>
              </button>
              <Button
                variant="secondary"
                size="sm"
                stretch="auto"
                label={t("usage.caps.remove")}
                aria-label={`${t("usage.caps.remove")}: ${targetLabel(cap)}`}
                disabled={busy}
                onClick={() => void remove(cap)}
              />
            </li>
          ))}
        </ul>
      )}
      <div className="grid grid-cols-1 gap-3 rounded-md border border-subtle p-3 sm:grid-cols-2">
        <SelectField<string>
          label={t("usage.caps.applies_to")}
          size="md"
          width="auto"
          options={[
            { value: WORKSPACE, label: t("usage.caps.scope.workspace") },
            { value: EVERYONE, label: t("usage.caps.scope.everyone") },
            ...members,
          ]}
          value={form.target}
          onValueChange={(value) => {
            if (value) pick(value);
          }}
        />
        <InputField
          id="usage-cap-tokens"
          size="md"
          orientation="vertical"
          label={t("usage.caps.max_tokens")}
          placeholder={t("usage.caps.no_limit")}
          inputMode="numeric"
          value={form.tokens}
          disabled={busy}
          {...(errors.max_tokens ? { error: errors.max_tokens } : {})}
          onChange={(event) => edit({ tokens: event.target.value })}
        />
        <InputField
          id="usage-cap-cost"
          size="md"
          orientation="vertical"
          label={t("usage.caps.max_cost_usd")}
          hint={t("usage.caps.cost_hint")}
          placeholder={t("usage.caps.no_limit")}
          inputMode="decimal"
          value={form.cost}
          disabled={busy}
          {...(errors.max_cost_usd ? { error: errors.max_cost_usd } : {})}
          onChange={(event) => edit({ cost: event.target.value })}
        />
        <InputField
          id="usage-cap-jobs"
          size="md"
          orientation="vertical"
          label={t("usage.caps.max_coding_jobs")}
          placeholder={t("usage.caps.no_limit")}
          inputMode="numeric"
          value={form.jobs}
          disabled={busy}
          {...(errors.max_coding_jobs ? { error: errors.max_coding_jobs } : {})}
          onChange={(event) => edit({ jobs: event.target.value })}
        />
        <div className="flex justify-end sm:col-span-2">
          <Button
            variant="primary"
            size="sm"
            stretch="auto"
            label={t("usage.caps.save")}
            loading={busy}
            onClick={() => void save()}
          />
        </div>
      </div>
    </section>
  );
});
