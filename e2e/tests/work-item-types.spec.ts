/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

// Work item types and their custom properties (plane.nexus): project settings -> Work item types, and the
// "Custom properties" group in the work item sidebar. Types are switched on per project, so each test makes its
// own project. Types and properties live in the workspace catalogue, where names must be unique: every name here
// comes from uniqueName().

import { uniqueName, type PlaneApi } from "../support/api";
import { expect, test } from "../support/fixtures";
import { storageStatePath } from "../support/seed";

interface WorkItemType {
  id: string;
  name: string;
  project_ids: string[];
}

interface WorkItemProperty {
  id: string;
  display_name: string;
  property_type: string;
  is_required: boolean;
  options: { id: string; name: string }[] | null;
}

/** A workspace type imported straight into `projectId`, which also switches types on there. */
function createType(api: PlaneApi, name: string, projectId: string): Promise<WorkItemType> {
  return api.post<WorkItemType>(api.workspacePath("work-item-types/"), { name, project_ids: [projectId] });
}

/** A workspace property, attached to `typeId`. */
async function createProperty(api: PlaneApi, typeId: string, body: Record<string, unknown>): Promise<WorkItemProperty> {
  const property = await api.post<WorkItemProperty>(api.workspacePath("work-item-properties/"), body);
  await api.post(api.workspacePath(`work-item-types/${typeId}/properties/`), { properties: [property.id] });
  return property;
}

test("project settings: a type is created with a required dropdown property", async ({ page, api, seed }) => {
  const project = await api.createProject(uniqueName("Types settings"));
  const typeName = uniqueName("Bug");
  const propertyName = uniqueName("Severity");

  await page.goto(`/${seed.workspace.slug}/settings/projects/${project.id}/work-item-types`);
  await expect(page.getByText("No work item types yet")).toBeVisible();
  const typesSwitch = page.getByRole("switch", { name: "Use work item types" });
  await expect(typesSwitch).not.toBeChecked();

  // The type, created straight into this project.
  await page.getByRole("button", { name: "Create type" }).click();
  const typeDialog = page.getByRole("dialog", { name: "Create work item type" });
  await typeDialog.getByLabel("Name").fill(typeName);
  await typeDialog.getByLabel("Description").fill("Something is broken");
  await typeDialog.getByRole("button", { name: "Create", exact: true }).click();
  await expect(page.getByText("Type created.")).toBeVisible();
  await expect(typeDialog).toBeHidden();
  const typeRow = page.getByTestId(/^work-item-type-/).filter({ hasText: typeName });
  await expect(typeRow).toBeVisible();
  // Creating a type into the project switches types on for it.
  await expect(typesSwitch).toBeChecked();

  // A required dropdown property with two options.
  await typeRow.getByRole("button", { name: "Show properties" }).click();
  await expect(typeRow.getByText("This type has no custom properties yet.")).toBeVisible();
  await typeRow.getByRole("button", { name: "Add property" }).click();
  const propertyDialog = page.getByRole("dialog", { name: "Add custom property" });
  await propertyDialog.getByLabel("Name").fill(propertyName);
  await propertyDialog.getByRole("combobox", { name: "Type" }).click();
  await page.getByRole("option", { name: "Dropdown", exact: true }).click();
  // No options yet: refused before anything is sent.
  await propertyDialog.getByRole("button", { name: "Add", exact: true }).click();
  await expect(propertyDialog.getByText("Add at least one option.")).toBeVisible();
  const addOption = propertyDialog.getByRole("textbox", { name: "Add option" });
  await addOption.fill("Low");
  await addOption.press("Enter");
  await addOption.fill("High");
  await addOption.press("Enter");
  await propertyDialog.getByRole("switch", { name: "Required", exact: true }).click();
  await propertyDialog.getByRole("button", { name: "Add", exact: true }).click();
  await expect(page.getByText("Property saved.")).toBeVisible();
  await expect(propertyDialog).toBeHidden();
  const propertyRow = typeRow.getByTestId(/^work-item-property-row-/);
  await expect(propertyRow).toHaveCount(1);
  await expect(propertyRow).toContainText(propertyName);
  await expect(propertyRow).toContainText("Dropdown");
  await expect(propertyRow).toContainText("Required");

  // It reached the API: the type is in the project, the property attached with its options.
  const types = await api.get<WorkItemType[]>(api.workspacePath(`projects/${project.id}/work-item-types/`));
  const type = types.find((candidate) => candidate.name === typeName);
  expect(type, "the type is in the project").toBeDefined();
  const properties = await api.get<WorkItemProperty[]>(
    api.workspacePath(`projects/${project.id}/work-item-types/${type!.id}/work-item-properties/`)
  );
  expect(properties).toHaveLength(1);
  expect(properties[0]).toMatchObject({ display_name: propertyName, property_type: "OPTION", is_required: true });
  expect(properties[0].options?.map((option) => option.name).toSorted()).toEqual(["High", "Low"]);
});

test("work item sidebar: the type's custom property values are checked and saved", async ({ page, api, seed }) => {
  const project = await api.createProject(uniqueName("Types sidebar"));
  const type = await createType(api, uniqueName("Incident"), project.id);
  const ticket = await createProperty(api, type.id, { display_name: uniqueName("Ticket"), property_type: "URL" });
  const impact = await createProperty(api, type.id, {
    display_name: uniqueName("Impact"),
    property_type: "OPTION",
    options: [{ name: "Minor" }, { name: "Major" }],
  });
  const major = impact.options!.find((option) => option.name === "Major")!.id;
  const item = await api.createWorkItem(uniqueName("Checkout is down"), { type_id: type.id }, project.id);

  await page.goto(`/${seed.workspace.slug}/browse/${project.identifier}-${item.sequence_id}/`);
  await expect(page.getByRole("combobox", { name: "Type", exact: true })).toContainText(type.name);

  // An invalid URL is refused in the page, before the API is asked.
  const ticketInput = page.getByRole("textbox", { name: ticket.display_name });
  await ticketInput.fill("not a url");
  await ticketInput.press("Enter");
  const urlError = page.getByText("Enter a full URL, starting with https://.");
  await expect(urlError).toBeVisible();
  await ticketInput.fill("https://status.example.com/incidents/42");
  await ticketInput.press("Enter");
  await expect(urlError).toBeHidden();

  await page.getByRole("combobox", { name: impact.display_name }).click();
  await page.getByRole("option", { name: "Major", exact: true }).click();

  await expect
    .poll(async () => {
      const values = await api.get<{ property_id: string; value: unknown }[]>(
        api.workspacePath(`projects/${project.id}/work-items/${item.id}/work-item-property-values/`)
      );
      return Object.fromEntries(values.map((value) => [value.property_id, value.value]));
    })
    .toEqual({ [ticket.id]: "https://status.example.com/incidents/42", [impact.id]: major });
});

test.describe("as a guest", () => {
  test.use({ storageState: storageStatePath("guest") });

  test("the work item type settings are not offered", async ({ page, seed }) => {
    await page.goto(`/${seed.workspace.slug}/settings/projects/${seed.project.id}/work-item-types`);
    await expect(page.getByText("Oops! You are not authorized to view this page")).toBeVisible();

    // The project's settings sidebar offers a guest General and Members only.
    await page.goto(`/${seed.workspace.slug}/settings/projects/${seed.project.id}`);
    await expect(page.getByRole("link", { name: "Members" }).first()).toBeVisible();
    await expect(page.getByRole("link", { name: "Work item types" })).toHaveCount(0);
  });
});
