/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { API_BASE_URL } from "@plane/constants";
import type { TInstanceSearchBackfill, TInstanceSearchEmbeddingsUpdate, TInstanceSearchSettings } from "@plane/types";
import { APIService } from "../api.service";

/** God mode's Search settings: the embeddings endpoint, the index's state and the backfill. Instance admins only. */
export class InstanceSearchService extends APIService {
  constructor(BASE_URL?: string) {
    super(BASE_URL || API_BASE_URL);
  }

  async settings(): Promise<TInstanceSearchSettings> {
    return this.get("/api/instances/search/settings/")
      .then((response) => response?.data)
      .catch((error) => {
        throw error?.response?.data;
      });
  }

  /** The API key is write-only: send the mask back (or leave it out) to keep the stored one, "" to remove it. */
  async updateSettings(data: TInstanceSearchEmbeddingsUpdate): Promise<TInstanceSearchSettings> {
    return this.patch("/api/instances/search/settings/", data)
      .then((response) => response?.data)
      .catch((error) => {
        throw error?.response?.data;
      });
  }

  async startBackfill(rebuild = false): Promise<TInstanceSearchBackfill> {
    return this.post("/api/instances/search/backfill/", { rebuild })
      .then((response) => response?.data)
      .catch((error) => {
        throw error?.response?.data;
      });
  }

  /** Create the embeddings table for the configured vector size (the vector extension must be installed). */
  async prepareVectors(recreate = false): Promise<TInstanceSearchSettings & { result: string }> {
    return this.post("/api/instances/search/vectors/", { recreate })
      .then((response) => response?.data)
      .catch((error) => {
        throw error?.response?.data;
      });
  }
}
