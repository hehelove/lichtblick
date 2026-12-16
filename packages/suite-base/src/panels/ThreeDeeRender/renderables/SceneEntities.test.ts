/** @jest-environment jsdom */

// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { SceneEntity, SceneEntityDeletionType, SceneUpdate } from "@foxglove/schemas";
import * as THREE from "three";

import { FoxgloveSceneEntities } from "./SceneEntities";
import type { IRenderer } from "../IRenderer";
import { makeLine, makeSceneEntity, point } from "../builders/sceneEntity";

jest.mock("three/examples/jsm/libs/draco/draco_decoder.wasm", () => "");

function entity(id: string, x = 0): SceneEntity {
  return makeSceneEntity({ id, lines: [makeLine({ points: [point(x), point(x + 1)] })] });
}

function makeRenderer(): IRenderer {
  return {
    hud: {},
    interfaceMode: "3d",
    topics: [],
    config: { topics: {} },
    settings: { setNodesForKey: jest.fn(), errors: { addToTopic: jest.fn() } },
    input: { canvasSize: new THREE.Vector2(800, 600) },
  } as unknown as IRenderer;
}

function renderablesByEntityId(extension: FoxgloveSceneEntities): Map<string, THREE.Object3D> {
  const topicEntities = extension.renderables.get("/map");
  const out = new Map<string, THREE.Object3D>();
  for (const child of topicEntities?.children ?? []) {
    const id = child.userData.entity?.id as string | undefined;
    if (id != undefined) {
      out.set(id, child);
    }
  }
  return out;
}

function createSender(extension: FoxgloveSceneEntities) {
  const subscription = extension.getSubscriptions()[0]!;
  expect(subscription.type).toBe("schema");
  if (subscription.type !== "schema") {
    throw new Error("expected schema subscription");
  }
  const handle = subscription.subscription.handler as (event: unknown) => void;
  return (entities: SceneEntity[], deletions: SceneUpdate["deletions"]) => {
    handle({
      topic: "/map",
      schemaName: "foxglove.SceneUpdate",
      receiveTime: { sec: 1, nsec: 0 },
      sizeInBytes: 1,
      message: { deletions, entities },
    });
  };
}

describe("场景实体快照更新", () => {
  it("全量快照混合非法删除类型时保留诊断并原位更新", () => {
    const renderer = makeRenderer();
    const addError = jest.spyOn(renderer.settings.errors, "addToTopic");
    const extension = new FoxgloveSceneEntities(renderer);
    const send = createSender(extension);
    const deletion = { id: "a", timestamp: { sec: 1, nsec: 0 } };
    send([entity("a"), entity("b")], []);
    const a = renderablesByEntityId(extension).get("a");

    send(
      [entity("a", 1)],
      [
        { ...deletion, type: SceneEntityDeletionType.ALL },
        { ...deletion, type: 999 as SceneEntityDeletionType },
        { ...deletion, type: SceneEntityDeletionType.MATCHING_ID },
      ],
    );

    expect(addError).toHaveBeenCalledWith(
      "/map",
      "INVALID_DELETION_TYPE",
      "Invalid deletion type 999",
    );
    const next = renderablesByEntityId(extension);
    expect(next.size).toBe(1);
    expect(next.get("a")).toBe(a);
    extension.dispose();
  });

  it("deletions=ALL + entities 按 ID 原位更新，保留稳定实体的 renderable，并删除/新增差异项", () => {
    const extension = new FoxgloveSceneEntities(makeRenderer());
    const send = createSender(extension);
    const all = [{ timestamp: { sec: 1, nsec: 0 }, type: SceneEntityDeletionType.ALL, id: "" }];

    send([entity("a", 0), entity("b", 10)], all);
    const first = renderablesByEntityId(extension);
    expect([...first.keys()].sort()).toEqual(["a", "b"]);
    const retained = first.get("b")!;

    send([entity("b", 20), entity("c", 30)], all);
    const second = renderablesByEntityId(extension);
    expect([...second.keys()].sort()).toEqual(["b", "c"]);
    // b 仍保留同一个 RenderableLines 对象，没有被 ALL 删除后再重建。
    expect(second.get("b")).toBe(retained);

    // 仅包含 ALL 时仍应清空所有实体。
    send([], all);
    expect([...renderablesByEntityId(extension).keys()]).toEqual([]);

    // MATCHING_ID 删除语义保持不变。
    send([entity("a", 0), entity("b", 10)], all);
    const beforeDelete = renderablesByEntityId(extension);
    send(
      [],
      [{ timestamp: { sec: 2, nsec: 0 }, type: SceneEntityDeletionType.MATCHING_ID, id: "a" }],
    );
    const afterDelete = renderablesByEntityId(extension);
    expect([...afterDelete.keys()]).toEqual(["b"]);
    expect(afterDelete.get("b")).toBe(beforeDelete.get("b"));
    extension.dispose();
  });
});
