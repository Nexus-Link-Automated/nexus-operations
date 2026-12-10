/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { action, makeObservable, observable, runInAction } from "mobx";
import { SlaService } from "@plane/services";
import type { TSlaPolicy, TSlaPolicyWrite } from "@plane/types";

/** The REST calls the store makes. `SlaService` in the app; a fake in tests. */
export type TSlaStoreService = Pick<
  SlaService,
  "listPolicies" | "createPolicy" | "updatePolicy" | "deletePolicy" | "reorderPolicies"
>;

export interface ISlaPolicyStore {
  /** Workspace slug → its policies in the order they are tried, once loaded. */
  policiesMap: Record<string, TSlaPolicy[]>;
  getPolicies: (workspaceSlug: string) => TSlaPolicy[] | undefined;
  /** Members and admins; a guest's 403 is thrown. */
  fetchPolicies: (workspaceSlug: string) => Promise<TSlaPolicy[]>;
  /** Admins only. An invalid policy is thrown with each field that is wrong (`fieldErrors`). */
  createPolicy: (workspaceSlug: string, data: Partial<TSlaPolicyWrite>) => Promise<TSlaPolicy>;
  updatePolicy: (workspaceSlug: string, policyId: string, data: Partial<TSlaPolicyWrite>) => Promise<TSlaPolicy>;
  /** Switches a policy on or off at once, and back if the API refuses. */
  setEnabled: (workspaceSlug: string, policyId: string, enabled: boolean) => Promise<TSlaPolicy>;
  deletePolicy: (workspaceSlug: string, policyId: string) => Promise<void>;
  /** Moves a policy one place up (-1) or down (+1); the order is saved, and restored if the API refuses. */
  movePolicy: (workspaceSlug: string, policyId: string, direction: -1 | 1) => Promise<void>;
}

/**
 * The workspace's SLA policies, in the order they are tried (the first that matches a request applies). Every
 * action throws the API's refusal as an `SlaServiceError` for the caller to show.
 */
export class SlaPolicyStore implements ISlaPolicyStore {
  policiesMap: Record<string, TSlaPolicy[]> = {};

  private service: TSlaStoreService;
  // Bumped by every change, so a list requested before it cannot overwrite it.
  private version: Record<string, number> = {};

  constructor(options: { service?: TSlaStoreService } = {}) {
    makeObservable<SlaPolicyStore, "upsert">(this, {
      policiesMap: observable,
      fetchPolicies: action,
      createPolicy: action,
      updatePolicy: action,
      setEnabled: action,
      deletePolicy: action,
      movePolicy: action,
      upsert: action,
    });
    this.service = options.service ?? new SlaService();
  }

  getPolicies = (workspaceSlug: string) => this.policiesMap[workspaceSlug];

  private bump(workspaceSlug: string) {
    this.version[workspaceSlug] = (this.version[workspaceSlug] ?? 0) + 1;
  }

  private upsert(workspaceSlug: string, policy: TSlaPolicy) {
    const list = this.policiesMap[workspaceSlug] ?? [];
    const index = list.findIndex((item) => item.id === policy.id);
    this.policiesMap[workspaceSlug] =
      index === -1 ? [...list, policy] : list.map((item) => (item.id === policy.id ? policy : item));
  }

  fetchPolicies = async (workspaceSlug: string) => {
    const started = this.version[workspaceSlug] ?? 0;
    const policies = await this.service.listPolicies(workspaceSlug);
    runInAction(() => {
      if ((this.version[workspaceSlug] ?? 0) === started) this.policiesMap[workspaceSlug] = policies;
    });
    return policies;
  };

  createPolicy = async (workspaceSlug: string, data: Partial<TSlaPolicyWrite>) => {
    const policy = await this.service.createPolicy(workspaceSlug, data);
    runInAction(() => {
      this.bump(workspaceSlug);
      this.upsert(workspaceSlug, policy);
    });
    return policy;
  };

  updatePolicy = async (workspaceSlug: string, policyId: string, data: Partial<TSlaPolicyWrite>) => {
    const policy = await this.service.updatePolicy(workspaceSlug, policyId, data);
    runInAction(() => {
      this.bump(workspaceSlug);
      this.upsert(workspaceSlug, policy);
    });
    return policy;
  };

  setEnabled = async (workspaceSlug: string, policyId: string, enabled: boolean) => {
    const previous = this.policiesMap[workspaceSlug]?.find((item) => item.id === policyId);
    if (previous) this.upsert(workspaceSlug, { ...previous, enabled });
    this.bump(workspaceSlug);
    try {
      return await this.updatePolicy(workspaceSlug, policyId, { enabled });
    } catch (error) {
      runInAction(() => {
        if (previous) this.upsert(workspaceSlug, previous);
      });
      throw error;
    }
  };

  deletePolicy = async (workspaceSlug: string, policyId: string) => {
    await this.service.deletePolicy(workspaceSlug, policyId);
    runInAction(() => {
      this.bump(workspaceSlug);
      this.policiesMap[workspaceSlug] = (this.policiesMap[workspaceSlug] ?? []).filter((item) => item.id !== policyId);
    });
  };

  movePolicy = async (workspaceSlug: string, policyId: string, direction: -1 | 1) => {
    const previous = this.policiesMap[workspaceSlug] ?? [];
    const index = previous.findIndex((item) => item.id === policyId);
    const target = index + direction;
    if (index === -1 || target < 0 || target >= previous.length) return;
    const next = [...previous];
    [next[index], next[target]] = [next[target], next[index]];
    this.policiesMap[workspaceSlug] = next;
    this.bump(workspaceSlug);
    try {
      const saved = await this.service.reorderPolicies(
        workspaceSlug,
        next.map((item) => item.id)
      );
      runInAction(() => {
        this.policiesMap[workspaceSlug] = saved;
      });
    } catch (error) {
      runInAction(() => {
        this.policiesMap[workspaceSlug] = previous;
      });
      throw error;
    }
  };
}
