/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
// plane imports
import { Button } from "@makeplane/propel/components/button";
import { InputField } from "@makeplane/propel/components/input-field";
import { Switch } from "@makeplane/propel/components/switch";
import { ConfirmDialog } from "@plane/blocks/dialog";
import { setToast } from "@plane/blocks/toast";
import { useTranslation } from "@plane/i18n";
import { PortalAdminService } from "@plane/services";
import type { TCustomerPortal, TPortalContact, TPortalSettings } from "@plane/types";
import { renderFormattedDate } from "@plane/utils";
// components
import type { DataTableColumn } from "@/components/common/data-table";
import { DataTable } from "@/components/common/data-table";
// local imports
import { contactProblems, portalErrorMessage } from "./helpers";

type Props = {
  workspaceSlug: string;
  customerId: string;
  isWorkspaceAdmin: boolean;
  /** Injected in tests. */
  service?: Pick<
    PortalAdminService,
    | "settings"
    | "customerPortal"
    | "setCustomerPortal"
    | "addContact"
    | "updateContact"
    | "removeContact"
    | "inviteContact"
  >;
};

const defaultService = new PortalAdminService();

/**
 * A customer's portal: whether its contacts may sign in, who they are, and their invites. Workspace members and
 * admins manage it (as they manage customers); the workspace portal itself is turned on in settings by an admin.
 */
export function CustomerPortalTab(props: Props) {
  const { workspaceSlug, customerId, isWorkspaceAdmin, service = defaultService } = props;
  const { t } = useTranslation();
  const [portal, setPortal] = useState<TCustomerPortal | null>(null);
  const [settings, setSettings] = useState<TPortalSettings | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [sendInvite, setSendInvite] = useState(true);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [removing, setRemoving] = useState<TPortalContact | null>(null);
  /** Why the last add was refused (the contact was not created), shown in the form. */
  const [addError, setAddError] = useState("");

  const load = useCallback(() => {
    setLoadFailed(false);
    Promise.all([service.customerPortal(workspaceSlug, customerId), service.settings(workspaceSlug)])
      .then(([customerPortal, workspacePortal]) => {
        setPortal(customerPortal);
        setSettings(workspacePortal);
        return customerPortal;
      })
      .catch(() => setLoadFailed(true));
  }, [service, workspaceSlug, customerId]);

  useEffect(load, [load]);

  const canInvite = !!portal?.enabled && !!portal.workspace_enabled && !!settings?.email_configured;

  const replaceContact = (contact: TPortalContact) =>
    setPortal((current) =>
      current ? { ...current, contacts: current.contacts.map((c) => (c.id === contact.id ? contact : c)) } : current
    );

  const run = async (work: () => Promise<void>, failure: string) => {
    setBusy(true);
    try {
      await work();
    } catch (error) {
      setToast({ type: "error", title: t(failure), message: portalErrorMessage(t, error) });
    } finally {
      setBusy(false);
    }
  };

  const toggle = (enabled: boolean) =>
    run(async () => {
      setPortal(await service.setCustomerPortal(workspaceSlug, customerId, enabled));
      setToast({
        type: "success",
        title: t(enabled ? "portal.customer.toasts.enabled" : "portal.customer.toasts.disabled"),
      });
    }, "portal.customer.toasts.update_failed");

  const add = () => {
    const problems = contactProblems(email, name);
    setErrors(problems);
    setAddError("");
    if (Object.keys(problems).length > 0) return;
    void (async () => {
      setBusy(true);
      try {
        const contact = await service.addContact(workspaceSlug, customerId, {
          email: email.trim(),
          name: name.trim() || undefined,
          invite: sendInvite && canInvite,
        });
        setPortal((current) => (current ? { ...current, contacts: [...current.contacts, contact] } : current));
        setEmail("");
        setName("");
        setToast({
          type: "success",
          title: t(sendInvite && canInvite ? "portal.contacts.toasts.added_invited" : "portal.contacts.toasts.added"),
        });
      } catch (error) {
        // The API refuses the whole add when the invite can't go out (portal off, no email, too soon, workspace
        // limit): say why next to the form, and that nobody was added, so the address can be fixed or the invite
        // unticked.
        setAddError(`${portalErrorMessage(t, error)} ${t("portal.contacts.not_added")}`);
      } finally {
        setBusy(false);
      }
    })();
  };

  if (loadFailed)
    return (
      <div role="alert" className="flex items-center gap-3 text-body-xs-regular text-danger-primary">
        {t("portal.customer.load_failed")}
        <Button variant="secondary" size="sm" stretch="auto" label={t("portal.retry")} onClick={load} />
      </div>
    );
  if (!portal || !settings)
    return (
      <p role="status" aria-busy="true" className="text-body-xs-regular text-tertiary">
        {t("portal.customer.loading")}
      </p>
    );

  const columns: DataTableColumn<TPortalContact>[] = [
    {
      key: "name",
      content: t("portal.contacts.columns.name"),
      tdRender: (contact) => (
        <span className="flex flex-col">
          <span className="text-body-xs-medium text-primary">{contact.name}</span>
          <span className="text-caption-md-regular text-tertiary">{contact.email}</span>
        </span>
      ),
    },
    {
      key: "status",
      content: t("portal.contacts.columns.status"),
      tdRender: (contact) => (
        <span className="text-body-xs-regular">
          {t(contact.is_active ? "portal.contacts.active" : "portal.contacts.deactivated")}
        </span>
      ),
    },
    {
      key: "last_login",
      content: t("portal.contacts.columns.last_login"),
      tdRender: (contact) => (
        <span className="text-body-xs-regular text-secondary">
          {contact.last_login_at
            ? renderFormattedDate(contact.last_login_at)
            : contact.invited_at
              ? t("portal.contacts.invited_on", { date: renderFormattedDate(contact.invited_at) })
              : t("portal.contacts.never")}
        </span>
      ),
    },
    {
      key: "actions",
      content: "",
      tdRender: (contact) => (
        <div className="flex justify-end gap-2 px-2">
          {contact.is_active && (
            <Button
              variant="secondary"
              size="sm"
              stretch="auto"
              disabled={busy || !canInvite}
              label={t("portal.contacts.invite")}
              aria-label={t("portal.contacts.invite_aria", { name: contact.name })}
              onClick={() =>
                void run(async () => {
                  replaceContact(await service.inviteContact(workspaceSlug, customerId, contact.id));
                  setToast({ type: "success", title: t("portal.contacts.toasts.invited", { email: contact.email }) });
                }, "portal.contacts.toasts.invite_failed")
              }
            />
          )}
          <Button
            variant="secondary"
            size="sm"
            stretch="auto"
            disabled={busy}
            label={t(contact.is_active ? "portal.contacts.deactivate" : "portal.contacts.activate")}
            aria-label={t(contact.is_active ? "portal.contacts.deactivate_aria" : "portal.contacts.activate_aria", {
              name: contact.name,
            })}
            onClick={() =>
              void run(async () => {
                replaceContact(
                  await service.updateContact(workspaceSlug, customerId, contact.id, { is_active: !contact.is_active })
                );
              }, "portal.contacts.toasts.update_failed")
            }
          />
          <Button
            variant="secondary"
            size="sm"
            stretch="auto"
            disabled={busy}
            label={t("portal.contacts.remove")}
            aria-label={t("portal.contacts.remove_aria", { name: contact.name })}
            onClick={() => setRemoving(contact)}
          />
        </div>
      ),
    },
  ];

  return (
    <section className="flex flex-col gap-5" aria-label={t("portal.customer.title")}>
      {!portal.workspace_enabled && (
        <p
          role="note"
          className="rounded-md border border-subtle bg-layer-1 px-3 py-2 text-body-xs-regular text-secondary"
        >
          {t("portal.customer.workspace_off")}{" "}
          {isWorkspaceAdmin && (
            <Link href={`/${workspaceSlug}/settings/customer-portal`} className="text-accent-primary hover:underline">
              {t("portal.customer.open_settings")}
            </Link>
          )}
        </p>
      )}
      {portal.workspace_enabled && !settings.email_configured && (
        <p
          role="note"
          className="rounded-md border border-subtle bg-layer-1 px-3 py-2 text-body-xs-regular text-secondary"
        >
          {t("portal.customer.email_off")}
        </p>
      )}
      <div className="flex items-start justify-between gap-4">
        <div className="flex flex-col gap-1">
          <span className="text-body-sm-medium text-primary">{t("portal.customer.enable")}</span>
          <span className="text-body-xs-regular text-tertiary">{t("portal.customer.enable_help")}</span>
          {portal.enabled && portal.workspace_enabled && portal.portal_url && (
            <span className="text-body-xs-regular text-secondary">
              {t("portal.customer.address")}{" "}
              <a
                href={portal.portal_url}
                target="_blank"
                rel="noreferrer"
                className="text-accent-primary hover:underline"
              >
                {portal.portal_url}
              </a>
            </span>
          )}
        </div>
        <Switch
          size="sm"
          checked={portal.enabled}
          disabled={busy}
          onCheckedChange={(checked) => void toggle(checked)}
          aria-label={t("portal.customer.enable")}
        />
      </div>

      <div className="flex flex-col gap-3">
        <h3 className="text-body-sm-semibold text-primary">{t("portal.contacts.title")}</h3>
        {portal.contacts.length === 0 ? (
          <p className="rounded-lg border border-subtle bg-surface-1 px-4 py-8 text-center text-body-sm-regular text-tertiary">
            {t("portal.contacts.empty")}
          </p>
        ) : (
          <DataTable<TPortalContact> columns={columns} data={portal.contacts} keyExtractor={(c) => c.id} />
        )}
      </div>

      <form
        noValidate
        className="flex flex-col gap-3 rounded-lg border border-subtle p-4"
        aria-label={t("portal.contacts.add_title")}
        onSubmit={(event) => {
          event.preventDefault();
          add();
        }}
      >
        <span className="text-body-sm-medium text-primary">{t("portal.contacts.add_title")}</span>
        <div className="grid gap-3 sm:grid-cols-2">
          <InputField
            id="portal-contact-email"
            name="email"
            type="email"
            size="lg"
            orientation="vertical"
            label={t("portal.contacts.fields.email")}
            required
            autoComplete="off"
            value={email}
            disabled={busy}
            onChange={(event) => setEmail(event.target.value)}
            {...(errors.email ? { error: t(errors.email) } : {})}
          />
          <InputField
            id="portal-contact-name"
            name="name"
            size="lg"
            orientation="vertical"
            label={t("portal.contacts.fields.name")}
            autoComplete="off"
            value={name}
            disabled={busy}
            onChange={(event) => setName(event.target.value)}
            {...(errors.name ? { error: t(errors.name) } : {})}
          />
        </div>
        <label className="flex items-center gap-2 text-body-xs-regular text-secondary">
          <input
            type="checkbox"
            checked={sendInvite && canInvite}
            disabled={!canInvite || busy}
            onChange={(event) => setSendInvite(event.target.checked)}
          />
          {t("portal.contacts.send_invite")}
        </label>
        {addError && (
          <p role="alert" className="text-body-xs-regular text-danger-primary">
            {addError}
          </p>
        )}
        <div>
          <Button
            type="submit"
            variant="primary"
            size="md"
            stretch="auto"
            disabled={busy}
            label={t("portal.contacts.add")}
          />
        </div>
      </form>

      <ConfirmDialog
        isOpen={!!removing}
        variant="danger"
        title={t("portal.contacts.remove_dialog.title", { name: removing?.name ?? "" })}
        content={t("portal.contacts.remove_dialog.description")}
        isSubmitting={busy}
        primaryButtonText={{ default: t("portal.contacts.remove"), loading: t("portal.contacts.removing") }}
        secondaryButtonText={t("common.cancel")}
        handleClose={() => setRemoving(null)}
        handleSubmit={async () => {
          const contact = removing;
          if (!contact) return;
          await run(async () => {
            await service.removeContact(workspaceSlug, customerId, contact.id);
            setPortal((current) =>
              current ? { ...current, contacts: current.contacts.filter((c) => c.id !== contact.id) } : current
            );
            setRemoving(null);
          }, "portal.contacts.toasts.remove_failed");
        }}
      />
    </section>
  );
}
