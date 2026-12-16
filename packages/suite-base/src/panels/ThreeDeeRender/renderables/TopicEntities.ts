// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import { SceneEntity, SceneEntityDeletion, SceneEntityDeletionType } from "@foxglove/schemas";

import { toNanoSec } from "@lichtblick/rostime";

import { PrimitivePool } from "./primitives/PrimitivePool";
import { RenderableArrows } from "./primitives/RenderableArrows";
import { RenderableCubes } from "./primitives/RenderableCubes";
import { RenderableCylinders } from "./primitives/RenderableCylinders";
import { RenderableLines } from "./primitives/RenderableLines";
import { RenderableModels } from "./primitives/RenderableModels";
import { RenderableSpheres } from "./primitives/RenderableSpheres";
import { RenderableTexts } from "./primitives/RenderableTexts";
import { RenderableTriangles } from "./primitives/RenderableTriangles";
import { ALL_PRIMITIVE_TYPES, PrimitiveType } from "./primitives/constants";
import { missingTransformMessage, MISSING_TRANSFORM } from "./transforms";
import type { IRenderer } from "../IRenderer";
import { BaseUserData, Renderable } from "../Renderable";
import { LayerSettingsEntity } from "../settings";
import { updatePose } from "../updatePose";

const INVALID_DELETION_TYPE = "INVALID_DELETION_TYPE";

export type EntityTopicUserData = BaseUserData & {
  topic: string;
  settings: LayerSettingsEntity;
};

type EntityRenderables = {
  [PrimitiveType.CUBES]?: RenderableCubes;
  [PrimitiveType.MODELS]?: RenderableModels;
  [PrimitiveType.LINES]?: RenderableLines;
  [PrimitiveType.CYLINDERS]?: RenderableCylinders;
  [PrimitiveType.ARROWS]?: RenderableArrows;
  [PrimitiveType.SPHERES]?: RenderableSpheres;
  [PrimitiveType.TEXTS]?: RenderableTexts;
  [PrimitiveType.TRIANGLES]?: RenderableTriangles;
};

const PRIMITIVE_KEYS = {
  [PrimitiveType.CUBES]: "cubes",
  [PrimitiveType.MODELS]: "models",
  [PrimitiveType.LINES]: "lines",
  [PrimitiveType.CYLINDERS]: "cylinders",
  [PrimitiveType.ARROWS]: "arrows",
  [PrimitiveType.SPHERES]: "spheres",
  [PrimitiveType.TEXTS]: "texts",
  [PrimitiveType.TRIANGLES]: "triangles",
} as const;

export class TopicEntities extends Renderable<EntityTopicUserData> {
  public override pickable = false;
  #renderablesById = new Map<string, EntityRenderables>();

  public constructor(
    name: string,
    private primitivePool: PrimitivePool,
    renderer: IRenderer,
    userData: EntityTopicUserData,
  ) {
    super(name, renderer, userData);
  }

  public override dispose(): void {
    // 逐个移除，确保跳转清场时也能发出 removed 事件并解除父节点引用。
    this.#deleteAllEntities();
  }

  public updateSettings(): void {
    // Updates each individual primitive renderable using the current topic settings
    for (const renderables of this.#renderablesById.values()) {
      for (const renderable of Object.values(renderables)) {
        renderable.updateSettings(this.userData.settings);
      }
    }
  }

  public setColorScheme(colorScheme: "dark" | "light"): void {
    for (const renderables of this.#renderablesById.values()) {
      for (const renderable of Object.values(renderables)) {
        renderable.setColorScheme(colorScheme);
      }
    }
  }

  public startFrame(currentTime: bigint, renderFrameId: string, fixedFrameId: string): void {
    this.visible = this.userData.settings.visible;
    if (!this.visible) {
      this.renderer.settings.errors.clearTopic(this.topic);
      return;
    }

    for (const renderables of this.#renderablesById.values()) {
      for (const renderable of Object.values(renderables)) {
        const entity = renderable.userData.entity;
        if (!entity) {
          continue;
        }

        // Check if this entity has expired
        const expiresAt = renderable.userData.expiresAt;
        if (expiresAt != undefined && currentTime > expiresAt) {
          this.#deleteEntity(entity.id);
          break;
        }

        const frameId = this.renderer.normalizeFrameId(entity.frame_id);
        const srcTime = entity.frame_locked ? currentTime : toNanoSec(entity.timestamp);
        const updated = updatePose(
          renderable,
          this.renderer.transformTree,
          renderFrameId,
          fixedFrameId,
          frameId,
          currentTime,
          srcTime,
        );
        renderable.visible = updated;
        const topic = this.userData.topic;
        if (!updated) {
          const message = missingTransformMessage(renderFrameId, fixedFrameId, frameId);
          this.renderer.settings.errors.addToTopic(topic, MISSING_TRANSFORM, message);
        } else {
          this.renderer.settings.errors.removeFromTopic(topic, MISSING_TRANSFORM);
        }
      }
    }
  }

  public addOrUpdateEntity(entity: SceneEntity, receiveTime: bigint): void {
    let renderables = this.#renderablesById.get(entity.id);
    if (!renderables) {
      renderables = {};
      this.#renderablesById.set(entity.id, renderables);
    }

    for (const primitiveType of ALL_PRIMITIVE_TYPES) {
      const hasPrimitives = entity[PRIMITIVE_KEYS[primitiveType]].length > 0;
      let renderable = renderables[primitiveType];
      if (hasPrimitives) {
        if (!renderable) {
          renderable = this.primitivePool.acquire(primitiveType);
          renderable.name = `${entity.id}:${primitiveType} on ${this.topic}`;
          renderable.userData.entityId = `${entity.id}:${primitiveType}`;
          renderable.userData.settingsPath = this.userData.settingsPath;
          renderable.setColorScheme(this.renderer.colorScheme);
          // @ts-expect-error TS doesn't know that renderable matches primitiveType
          renderables[primitiveType] = renderable;
          this.add(renderable);
        }
        renderable.update(this.userData.topic, entity, this.userData.settings, receiveTime);
      } else if (renderable) {
        this.remove(renderable);
        delete renderables[primitiveType];
        this.primitivePool.release(primitiveType, renderable);
      }
    }
  }

  public syncEntities(
    deletions: readonly SceneEntityDeletion[],
    entities: readonly SceneEntity[],
    receiveTime: bigint,
  ): void {
    // 一条消息的全部删除指令均先于实体更新。存在 ALL 时，单独的 ID 删除不再改变结果。
    const clearsAll = deletions.some((deletion) => deletion.type === SceneEntityDeletionType.ALL);
    for (const deletion of deletions) {
      switch (deletion.type) {
        case SceneEntityDeletionType.MATCHING_ID:
          if (!clearsAll) {
            this.#deleteEntity(deletion.id);
          }
          break;
        case SceneEntityDeletionType.ALL:
          break;
        default:
          this.renderer.settings.errors.addToTopic(
            this.topic,
            INVALID_DELETION_TYPE,
            `Invalid deletion type ${deletion.type}`,
          );
      }
    }

    if (clearsAll) {
      if (entities.length === 0) {
        this.#deleteAllEntities();
        return;
      }
      // 全量快照只回收消失的 ID，保留稳定实体的图元、缓冲和选中状态。
      const nextIds = new Set<string>();
      for (const entity of entities) {
        nextIds.add(entity.id);
      }
      for (const id of this.#renderablesById.keys()) {
        if (!nextIds.has(id)) {
          this.#deleteEntity(id);
        }
      }
    }
    for (const entity of entities) {
      this.addOrUpdateEntity(entity, receiveTime);
    }
  }

  #removeRenderables(renderables: EntityRenderables): void {
    for (const [primitiveType, primitive] of Object.entries(renderables) as [
      PrimitiveType,
      EntityRenderables[PrimitiveType],
    ][]) {
      if (primitive) {
        this.remove(primitive);
        this.primitivePool.release(primitiveType, primitive);
      }
    }
  }

  #deleteEntity(id: string) {
    const renderables = this.#renderablesById.get(id);
    if (renderables) {
      this.#removeRenderables(renderables);
    }
    this.#renderablesById.delete(id);
  }

  #deleteAllEntities() {
    for (const renderables of this.#renderablesById.values()) {
      this.#removeRenderables(renderables);
    }
    this.#renderablesById.clear();
  }
}
