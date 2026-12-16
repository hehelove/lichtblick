/** @jest-environment jsdom */

// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { LineType, SceneEntity } from "@foxglove/schemas";
import * as THREE from "three";
import { LineSegments2 } from "three/examples/jsm/lines/LineSegments2.js";

import { RenderableLines } from "./RenderableLines";
import type { IRenderer } from "../../IRenderer";
import { makeLine, makeSceneEntity, point } from "../../builders/sceneEntity";
import type { LayerSettingsEntity } from "../../settings";

const settings: LayerSettingsEntity = {
  showOutlines: true,
  visible: true,
  color: undefined,
  selectedIdVariable: undefined,
};

function makeEntity(lines: SceneEntity["lines"]): SceneEntity {
  return makeSceneEntity({ lines });
}

function getRendered(lines: RenderableLines) {
  const lineObject = lines.children[0];
  const rendered = lineObject?.children[0];
  if (lineObject == undefined || !(rendered instanceof LineSegments2)) {
    throw new Error("未找到线条节点");
  }
  return { lineObject, rendered };
}

function getBuffer(geometry: THREE.BufferGeometry, name = "instanceStart") {
  const attribute = geometry.getAttribute(name);
  if (
    !(attribute instanceof THREE.InterleavedBufferAttribute) ||
    !(attribute.data instanceof THREE.InstancedInterleavedBuffer)
  ) {
    throw new Error(`未找到实例化交错缓冲 ${name}`);
  }
  return attribute.data;
}

describe("线条按需更新与缓冲复用", () => {
  const renderer = {
    input: { canvasSize: new THREE.Vector2(800, 600) },
  } as unknown as IRenderer;

  it("相同内容跳过上传，仅位姿变化不重建几何或材质", () => {
    const lines = new RenderableLines(renderer);
    lines.update("/map", makeEntity([makeLine()]), settings, 1n);
    const { lineObject, rendered } = getRendered(lines);
    const positions = getBuffer(rendered.geometry);
    const positionVersion = positions.version;
    const materialVersion = rendered.material.version;

    // 内容和位姿相同，但对象引用发生变化。
    lines.update("/map", makeEntity([makeLine()]), settings, 2n);
    expect(getRendered(lines).rendered).toBe(rendered);
    expect(getBuffer(rendered.geometry)).toBe(positions);
    expect(positions.version).toBe(positionVersion);
    expect(rendered.material.version).toBe(materialVersion);

    // 位姿变化只移动节点。
    const moved = makeLine({
      pose: { ...makeLine().pose, position: point(5, 2) },
    });
    lines.update("/map", makeEntity([moved]), settings, 3n);
    expect(positions.version).toBe(positionVersion);
    expect(rendered.material.version).toBe(materialVersion);
    expect(lineObject.position.x).toBe(5);
    expect(lineObject.position.y).toBe(2);

    // 同一位置缓冲原位更新。
    const previousGeometry = rendered.geometry;
    const changed = makeLine({
      pose: moved.pose,
      points: [point(0), point(3)],
    });
    lines.update("/map", makeEntity([changed]), settings, 4n);
    expect(getRendered(lines).rendered.geometry).toBe(previousGeometry);
    expect(getBuffer(previousGeometry)).toBe(positions);
    expect(positions.version).toBeGreaterThan(positionVersion);
    expect(previousGeometry.getAttribute("instanceStart").array).toBe(positions.array);
    expect(Array.from(positions.array.slice(0, 6))).toEqual([0, 0, 0, 3, 0, 0]);
    expect(previousGeometry.boundingBox?.max.x).toBe(3);
    expect(rendered.material.version).toBe(materialVersion);

    // 单色变化只更新材质参数。
    const geometryVersion = positions.version;
    const previousColorVersion = rendered.material.version;
    const recolored = makeLine({
      pose: moved.pose,
      points: changed.points,
      color: { r: 0, g: 1, b: 0, a: 0.5 },
    });
    lines.update("/map", makeEntity([recolored]), settings, 5n);
    expect(getBuffer(getRendered(lines).rendered.geometry)).toBe(positions);
    expect(positions.version).toBe(geometryVersion);
    expect(rendered.material.version).toBe(previousColorVersion);
    expect(rendered.material.color.g).toBeGreaterThan(0.9);
    expect(rendered.material.color.r).toBe(0);
    lines.dispose();
  });

  it("容量增长时重建缓冲，缩小时复用缓冲且包围盒不包含旧数据", () => {
    const lines = new RenderableLines(renderer);
    lines.update("/map", makeEntity([makeLine({ points: [point(0), point(1)] })]), settings, 1n);
    const { rendered: initialRendered } = getRendered(lines);
    const initialGeometry = initialRendered.geometry;
    expect(initialGeometry.instanceCount).toBe(1);

    // 三段线需要扩容。
    const grown = makeLine({ points: [point(0), point(1), point(2), point(3)] });
    lines.update("/map", makeEntity([grown]), settings, 2n);
    const { rendered } = getRendered(lines);
    const grownGeometry = rendered.geometry;
    expect(grownGeometry).not.toBe(initialGeometry);
    expect(grownGeometry.instanceCount).toBe(3);
    expect(grownGeometry.boundingBox?.max.x).toBe(3);
    expect(lines.children).toHaveLength(1);

    // 缩小后实例数和包围盒只包含有效数据。
    const shrunk = makeLine({ points: [point(0), point(0.5)] });
    lines.update("/map", makeEntity([shrunk]), settings, 3n);
    expect(getRendered(lines).rendered.geometry).toBe(grownGeometry);
    expect(grownGeometry.instanceCount).toBe(1);
    expect(grownGeometry.boundingBox?.max.x).toBe(0.5);
    expect(grownGeometry.boundingSphere?.radius).toBeLessThanOrEqual(0.2500001);
    lines.dispose();
  });

  it("仅在线型定义或着色模式变化时重新编译材质", () => {
    const lines = new RenderableLines(renderer);
    lines.update(
      "/map",
      makeEntity([makeLine({ thickness: 2, scale_invariant: true })]),
      settings,
      1n,
    );
    const { rendered } = getRendered(lines);
    const initialVersion = rendered.material.version;
    const positions = getBuffer(rendered.geometry);
    const positionVersion = positions.version;

    // 线宽属于材质参数，不触发重新编译。
    lines.update(
      "/map",
      makeEntity([makeLine({ thickness: 4, scale_invariant: true })]),
      settings,
      2n,
    );
    expect(positions.version).toBe(positionVersion);
    expect(rendered.material.linewidth).toBe(4);
    expect(rendered.material.version).toBe(initialVersion);

    // 切换线宽单位会改变 WORLD_UNITS 宏。
    lines.update(
      "/map",
      makeEntity([makeLine({ thickness: 4, scale_invariant: false })]),
      settings,
      3n,
    );
    expect(positions.version).toBe(positionVersion);
    expect(rendered.material.version).toBeGreaterThan(initialVersion);

    // 启用逐点颜色时切换一次着色器。
    const vertexColored = makeLine({
      thickness: 4,
      scale_invariant: false,
      colors: [
        { r: 1, g: 0, b: 0, a: 1 },
        { r: 0, g: 0, b: 1, a: 1 },
      ],
    });
    lines.update("/map", makeEntity([vertexColored]), settings, 4n);
    expect(positions.version).toBe(positionVersion);
    expect(rendered.material.vertexColors).toBe(true);
    const vertexColorVersion = rendered.material.version;
    const firstBuffer = getBuffer(rendered.geometry, "instanceColorStart");
    const versionAfterVertexColor = firstBuffer.version;

    const updatedColors = makeLine({
      thickness: 4,
      scale_invariant: false,
      colors: [
        { r: 0, g: 1, b: 0, a: 1 },
        { r: 1, g: 1, b: 0, a: 1 },
      ],
    });
    lines.update("/map", makeEntity([updatedColors]), settings, 5n);
    expect(getRendered(lines).rendered).toBe(rendered);
    expect(getBuffer(rendered.geometry, "instanceColorStart")).toBe(firstBuffer);
    expect(positions.version).toBe(positionVersion);
    expect(firstBuffer.version).toBeGreaterThan(versionAfterVertexColor);
    expect(rendered.material.version).toBe(vertexColorVersion);
    // 原位写入起点、终点的颜色。
    expect(Array.from(firstBuffer.array as Float32Array)).toEqual([0, 1, 0, 1, 1, 1, 0, 1]);
    lines.dispose();
  });

  it("仅移动顶点时复用颜色，重排索引时同步更新位置和颜色", () => {
    const lines = new RenderableLines(renderer);
    const red = { r: 1, g: 0, b: 0, a: 1 };
    const blue = { r: 0, g: 0, b: 1, a: 1 };
    const line = makeLine({ colors: [red, blue], indices: [0, 1] });
    lines.update("/map", makeEntity([line]), settings, 1n);
    const { rendered } = getRendered(lines);
    const positions = getBuffer(rendered.geometry);
    const colors = getBuffer(rendered.geometry, "instanceColorStart");
    const initialVersion = colors.version;

    const moved = makeLine({
      colors: [{ ...red }, { ...blue }],
      indices: [0, 1],
      points: [point(2), point(4)],
    });
    lines.update("/map", makeEntity([moved]), settings, 2n);
    expect(getBuffer(getRendered(lines).rendered.geometry, "instanceColorStart")).toBe(colors);
    expect(colors.version).toBe(initialVersion);
    expect(Array.from(positions.array)).toEqual([2, 0, 0, 4, 0, 0]);

    lines.update("/map", makeEntity([{ ...moved, indices: [1, 0] }]), settings, 3n);
    expect(Array.from(positions.array)).toEqual([4, 0, 0, 2, 0, 0]);
    expect(colors.version).toBeGreaterThan(initialVersion);
    expect(Array.from(colors.array)).toEqual([0, 0, 1, 1, 1, 0, 0, 1]);
    lines.dispose();
  });

  it("图层覆盖色期间跳过逐点上传，恢复时使用最新逐点色", () => {
    const lines = new RenderableLines(renderer);
    const red = { r: 1, g: 0, b: 0, a: 1 };
    const blue = { r: 0, g: 0, b: 1, a: 1 };
    const override = { ...settings, color: "#00ff00" };
    lines.update("/map", makeEntity([makeLine({ colors: [red, blue] })]), settings, 1n);
    const { rendered } = getRendered(lines);
    const positions = getBuffer(rendered.geometry);
    const colors = getBuffer(rendered.geometry, "instanceColorStart");
    const positionVersion = positions.version;
    const colorVersion = colors.version;

    lines.updateSettings(override);
    lines.update("/map", makeEntity([makeLine({ colors: [blue, red] })]), override, 2n);
    expect(rendered.material.vertexColors).toBe(false);
    expect(rendered.material.color.g).toBe(1);
    expect(colors.version).toBe(colorVersion);
    lines.updateSettings(settings);
    expect(rendered.material.vertexColors).toBe(true);
    expect(colors.version).toBeGreaterThan(colorVersion);
    expect(positions.version).toBe(positionVersion);
    expect(Array.from(colors.array)).toEqual([0, 0, 1, 1, 1, 0, 0, 1]);
    lines.dispose();
  });

  it("扩容、新增图元及复挂缓存节点继承当前选中层", () => {
    const lines = new RenderableLines(renderer);
    const initial = makeLine();
    const expanded = makeLine({ points: [point(0), point(1), point(2)] });
    const empty = makeLine({ points: [] });
    lines.update("/map", makeEntity([initial]), settings, 1n);
    lines.traverse((node) => {
      node.layers.set(1);
    });

    lines.update("/map", makeEntity([expanded, initial]), settings, 2n);
    expect(lines.children).toHaveLength(2);
    lines.traverse((node) => {
      expect(node.layers.mask).toBe(2);
    });

    lines.update("/map", makeEntity([empty, initial]), settings, 3n);
    lines.traverse((node) => {
      node.layers.set(0);
    });
    lines.update("/map", makeEntity([expanded, initial]), settings, 4n);
    expect(lines.children).toHaveLength(2);
    lines.traverse((node) => {
      expect(node.layers.mask).toBe(1);
    });
    lines.dispose();
  });

  it("零段隐藏后恢复原几何时仍应用待更新的线宽和颜色", () => {
    const lines = new RenderableLines(renderer);
    const hidden = makeLine({
      points: [point(0)],
      thickness: 4,
      color: { r: 0, g: 1, b: 0, a: 1 },
    });
    lines.update("/map", makeEntity([makeLine()]), settings, 1n);
    const { rendered } = getRendered(lines);
    lines.update("/map", makeEntity([hidden]), settings, 2n);
    expect(rendered.visible).toBe(false);

    lines.update("/map", makeEntity([{ ...hidden, points: [point(0), point(1)] }]), settings, 3n);
    expect(rendered.visible).toBe(true);
    expect(rendered.material.linewidth).toBe(4);
    expect(rendered.material.color.g).toBe(1);
    lines.dispose();
  });

  it("LINE_LIST 与索引/闭合线按段写入位置", () => {
    const lines = new RenderableLines(renderer);
    const list = makeLine({
      type: LineType.LINE_LIST,
      points: [point(0), point(1), point(2), point(3)],
    });
    lines.update("/map", makeEntity([list]), settings, 1n);
    const { rendered } = getRendered(lines);
    expect(rendered.geometry.instanceCount).toBe(2);
    expect(Array.from(getBuffer(rendered.geometry).array.slice(0, 12))).toEqual([
      0, 0, 0, 1, 0, 0, 2, 0, 0, 3, 0, 0,
    ]);

    const red = { r: 1, g: 0, b: 0, a: 1 };
    const green = { r: 0, g: 1, b: 0, a: 1 };
    const blue = { r: 0, g: 0, b: 1, a: 1 };
    const indexedLoop = makeLine({
      type: LineType.LINE_LOOP,
      points: [point(0), point(1), point(2)],
      indices: [0, 2, 1],
      colors: [red, green, blue],
    });
    lines.update("/map", makeEntity([indexedLoop]), settings, 2n);
    const { rendered: loopRendered } = getRendered(lines);
    expect(loopRendered.geometry.instanceCount).toBe(3);
    expect(Array.from(getBuffer(loopRendered.geometry, "instanceColorStart").array)).toEqual([
      1, 0, 0, 1, 0, 0, 1, 1, 0, 1, 0, 1, 1, 0, 0, 1,
    ]);
    expect(Array.from(getBuffer(loopRendered.geometry).array.slice(0, 18))).toEqual([
      0, 0, 0, 2, 0, 0, 2, 0, 0, 1, 0, 0, 1, 0, 0, 0, 0, 0,
    ]);
    lines.dispose();
  });

  it("空图元、前导空图元与数量变化时保持活动子节点一致", () => {
    const lines = new RenderableLines(renderer);
    lines.update("/map", makeEntity([makeLine()]), settings, 1n);
    expect(lines.children).toHaveLength(1);

    const empty = makeLine({ points: [] });
    lines.update("/map", makeEntity([empty]), settings, 2n);
    expect(lines.children).toHaveLength(0);

    // 前导空图元会留下稀疏槽位。
    lines.update("/map", makeEntity([empty, makeLine()]), settings, 3n);
    expect(lines.children).toHaveLength(1);
    lines.update("/map", makeEntity([makeLine()]), settings, 4n);
    expect(lines.children).toHaveLength(1);
    lines.dispose();
    expect(lines.children).toHaveLength(0);
  });
});
