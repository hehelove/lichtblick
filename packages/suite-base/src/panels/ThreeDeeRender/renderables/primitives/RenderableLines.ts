// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import { LinePrimitive, LineType, SceneEntity } from "@foxglove/schemas";
import * as THREE from "three";
import { Line2 } from "three/examples/jsm/lines/Line2.js";
import { LineGeometry } from "three/examples/jsm/lines/LineGeometry.js";
import { LineSegments2 } from "three/examples/jsm/lines/LineSegments2.js";
import { LineSegmentsGeometry } from "three/examples/jsm/lines/LineSegmentsGeometry.js";
import { assert } from "ts-essentials";

import { toNanoSec } from "@lichtblick/rostime";
import { LineMaterialWithAlphaVertex } from "@lichtblick/suite-base/panels/ThreeDeeRender/LineMaterialWithAlphaVertex";

import { RenderablePrimitive } from "./RenderablePrimitive";
import type { IRenderer } from "../../IRenderer";
import { makeRgba, rgbToThreeColor, SRGBToLinear, stringToRgba } from "../../color";
import { LayerSettingsEntity } from "../../settings";

const tempRgba = makeRgba();

// 每段线的交错缓冲依次存放起点和终点的三维坐标。
const POSITION_FLOATS_PER_SEGMENT = 6;

export class RenderableLines extends RenderablePrimitive {
  #lines: (LinePrimitiveRenderable | undefined)[] = [];
  #previousLineCount = 0;
  public constructor(renderer: IRenderer) {
    super("", renderer);
  }

  #updateLines(lines: LinePrimitive[]) {
    // 只检查前后两帧涉及的槽位，保留暂时移除的图元供下一帧复用。
    const count = Math.max(this.#previousLineCount, lines.length);
    for (let idx = 0; idx < count; idx++) {
      const primitive = lines[idx];
      let lineRenderable = this.#lines[idx];
      if (primitive == undefined || primitive.points.length === 0) {
        lineRenderable?.removeFromParent();
        continue;
      }
      if (lineRenderable == undefined) {
        lineRenderable = new LinePrimitiveRenderable(this.renderer.input.canvasSize);
        this.#lines[idx] = lineRenderable;
      }
      lineRenderable.update(primitive, this.userData.settings.color);

      lineRenderable.position.set(
        primitive.pose.position.x,
        primitive.pose.position.y,
        primitive.pose.position.z,
      );
      lineRenderable.quaternion.set(
        primitive.pose.orientation.x,
        primitive.pose.orientation.y,
        primitive.pose.orientation.z,
        primitive.pose.orientation.w,
      );
      if (lineRenderable.parent !== this) {
        this.add(lineRenderable);
      }
    }
    this.#previousLineCount = lines.length;
  }

  public override dispose(): void {
    // 前导空图元会形成稀疏数组。
    for (const line of this.#lines) {
      if (line != undefined) {
        line.dispose();
        line.removeFromParent();
      }
    }
    this.clear();
    this.#lines.length = 0;
    this.#previousLineCount = 0;
  }

  public override update(
    topic: string | undefined,
    entity: SceneEntity | undefined,
    settings: LayerSettingsEntity,
    receiveTime: bigint,
  ): void {
    super.update(topic, entity, settings, receiveTime);
    if (entity) {
      const lifetimeNs = toNanoSec(entity.lifetime);
      this.userData.expiresAt = lifetimeNs === 0n ? undefined : receiveTime + lifetimeNs;
      this.#updateLines(entity.lines);
    }
  }

  public updateSettings(settings: LayerSettingsEntity): void {
    this.update(this.userData.topic, this.userData.entity, settings, this.userData.receiveTime);
  }
}

const MIN_PICKING_LINE_WIDTH_PX = 5;

class LinePrimitiveRenderable extends THREE.Object3D {
  #geometry: LineSegmentsGeometry | LineGeometry | undefined;
  #positionBuffer: THREE.InstancedInterleavedBuffer | undefined;
  #colorBuffer: THREE.InstancedInterleavedBuffer | undefined;
  #capacitySegments = 0;

  #material: LineMaterialWithAlphaVertex;
  #pickingMaterial: PickingMaterial;
  #line: LineSegments2 | Line2 | undefined;
  #lineType: LineType | undefined;
  #primitive?: LinePrimitive;
  #colorOverride: string | undefined;

  public constructor(canvasSize: THREE.Vector2) {
    super();
    this.#material = new LineMaterialWithAlphaVertex({
      transparent: true,
      depthWrite: false,
      resolution: canvasSize.clone(),
    });
    this.#pickingMaterial = new PickingMaterial();
    this.#pickingMaterial.resolution.copy(canvasSize);
  }

  public update(primitive: LinePrimitive, colorOverride: string | undefined): void {
    const layout = lineLayoutForPrimitive(primitive);
    const { isSegments, segmentCount } = layout;
    if (this.#line != undefined) {
      this.#line.visible = segmentCount > 0;
    }
    if (segmentCount === 0) {
      // 保留上次实际写入缓冲的内容作为比较基准，恢复可见时再应用新样式。
      return;
    }

    const previous = this.#primitive;
    const vertexColors = !colorOverride && primitive.colors.length > 0;
    // 索引和拓扑同时决定位置与逐点颜色的排列，位姿由外层节点单独更新。
    const topologyDirty =
      previous?.type !== primitive.type ||
      previous.points.length !== primitive.points.length ||
      !arraysEqual(previous.indices, primitive.indices, sameNumber);
    const geometryDirty =
      topologyDirty || !arraysEqual(previous.points, primitive.points, linePrimitiveVecEqual);
    const colorDirty =
      vertexColors &&
      (topologyDirty ||
        !this.#material.vertexColors ||
        !arraysEqual(previous.colors, primitive.colors, linePrimitiveColorEqual) ||
        (primitive.colors.length < primitive.points.length &&
          !linePrimitiveColorEqual(previous.color, primitive.color)));
    const materialDirty =
      previous?.thickness !== primitive.thickness ||
      previous.scale_invariant !== primitive.scale_invariant ||
      this.#material.vertexColors !== vertexColors ||
      this.#colorOverride !== colorOverride ||
      (!vertexColors &&
        !colorOverride &&
        !linePrimitiveColorEqual(previous.color, primitive.color));

    if (geometryDirty) {
      this.#ensureGeometry(primitive, segmentCount);
      assert(this.#geometry, "Geometry must be initialized");
      assert(this.#positionBuffer, "Position buffer must be initialized");
      const positions = this.#positionBuffer.array as Float32Array;
      writeSegmentPositions(positions, primitive, layout);
      this.#positionBuffer.updateRange.offset = 0;
      this.#positionBuffer.updateRange.count = segmentCount * POSITION_FLOATS_PER_SEGMENT;
      this.#positionBuffer.needsUpdate = true;
      this.#geometry.instanceCount = segmentCount;
      updateLineBounds(this.#geometry, positions, segmentCount);
    }

    if (colorDirty) {
      const colorBuffer = this.#ensureColorBuffer(layout);
      const vertexCount = isSegments ? segmentCount * 2 : segmentCount + 1;
      writeVertexColors(colorBuffer.array as Float32Array, primitive, vertexCount, layout);
      colorBuffer.updateRange.offset = 0;
      colorBuffer.updateRange.count = vertexCount * 4;
      colorBuffer.needsUpdate = true;
    }

    if (materialDirty) {
      const singleColor = colorOverride
        ? stringToRgba(tempRgba, colorOverride)
        : vertexColors
          ? undefined
          : primitive.color;
      this.#updateMaterial(primitive, singleColor);
    }
    this.#primitive = primitive;
    this.#colorOverride = colorOverride;
  }

  #ensureGeometry(primitive: LinePrimitive, segmentCount: number): void {
    const geometryNeedsRecreated =
      this.#geometry == undefined ||
      this.#lineType !== primitive.type ||
      this.#capacitySegments < segmentCount;
    if (!geometryNeedsRecreated) {
      return;
    }

    if (this.#geometry != undefined) {
      this.#geometry.dispose();
    }
    this.#geometry = undefined;
    this.#positionBuffer = undefined;
    this.#colorBuffer = undefined;

    if (this.#line != undefined) {
      this.#line.removeFromParent();
      this.#line = undefined;
    }

    const capacity =
      this.#lineType === primitive.type
        ? Math.max(segmentCount, Math.ceil(this.#capacitySegments * 1.5))
        : segmentCount;

    this.#lineType = primitive.type;
    let geometry: LineSegmentsGeometry | LineGeometry;
    let line: LineSegments2 | Line2;
    switch (primitive.type) {
      case LineType.LINE_STRIP:
      case LineType.LINE_LOOP: {
        const lineGeometry = new LineGeometry(); // separate variable to work around typescript refinement
        geometry = lineGeometry;
        line = new Line2(lineGeometry, this.#material);
        break;
      }
      case LineType.LINE_LIST: {
        const lineGeometry = new LineSegmentsGeometry();
        geometry = lineGeometry;
        line = new LineSegments2(lineGeometry, this.#material);
        break;
      }
    }

    const positionBuffer = new THREE.InstancedInterleavedBuffer(
      new Float32Array(capacity * POSITION_FLOATS_PER_SEGMENT),
      POSITION_FLOATS_PER_SEGMENT,
      1,
    );
    positionBuffer.setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute(
      "instanceStart",
      new THREE.InterleavedBufferAttribute(positionBuffer, 3, 0),
    );
    geometry.setAttribute(
      "instanceEnd",
      new THREE.InterleavedBufferAttribute(positionBuffer, 3, 3),
    );

    this.#geometry = geometry;
    this.#positionBuffer = positionBuffer;
    this.#capacitySegments = capacity;
    this.#line = line;

    line.userData.pickingMaterial = this.#pickingMaterial;
    this.userData.pickingMaterial = this.#pickingMaterial;
    line.layers.mask = this.layers.mask;
    this.add(line);
  }

  #ensureColorBuffer(layout: LineLayout): THREE.InstancedInterleavedBuffer {
    if (this.#colorBuffer != undefined) {
      return this.#colorBuffer;
    }
    const geometry = this.#geometry;
    assert(geometry, "Geometry must be initialized");

    const stride = layout.isSegments ? 8 : 4;
    const colorCount = layout.isSegments ? this.#capacitySegments * 2 : this.#capacitySegments + 1;
    const colorBuffer = new THREE.InstancedInterleavedBuffer(
      new Float32Array(colorCount * 4),
      stride,
      1,
    );
    colorBuffer.setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute(
      "instanceColorStart",
      new THREE.InterleavedBufferAttribute(colorBuffer, 4, 0),
    );
    geometry.setAttribute(
      "instanceColorEnd",
      new THREE.InterleavedBufferAttribute(colorBuffer, 4, 4),
    );
    this.#colorBuffer = colorBuffer;
    return colorBuffer;
  }

  #updateMaterial(primitive: LinePrimitive, singleColor: LinePrimitive["color"] | undefined): void {
    const vertexColors = singleColor == undefined;
    const worldUnits = !primitive.scale_invariant;
    const material = this.#material;
    if (material.worldUnits !== worldUnits || material.vertexColors !== vertexColors) {
      material.worldUnits = worldUnits;
      material.vertexColors = vertexColors;
      material.needsUpdate = true;
    }
    material.lineWidth = primitive.thickness;
    const color = material.color as THREE.Color;
    if (vertexColors) {
      color.setRGB(1, 1, 1);
      material.setOpacity(1);
    } else {
      rgbToThreeColor(color, singleColor);
      material.setOpacity(singleColor.a);
    }

    if (this.#pickingMaterial.worldUnits !== worldUnits) {
      this.#pickingMaterial.worldUnits = worldUnits;
      this.#pickingMaterial.needsUpdate = true;
    }
    this.#pickingMaterial.lineWidth = primitive.scale_invariant
      ? Math.max(primitive.thickness, MIN_PICKING_LINE_WIDTH_PX)
      : primitive.thickness;
    this.#pickingMaterial.uniformsNeedUpdate = true;
  }

  public dispose(): void {
    this.#line?.removeFromParent();
    this.#geometry?.dispose();
    this.#material.dispose();
    this.#pickingMaterial.dispose();
    this.#positionBuffer = undefined;
    this.#colorBuffer = undefined;
    this.#geometry = undefined;
    this.#line = undefined;
  }
}

function sameNumber(a: number, b: number): boolean {
  return a === b || (Number.isNaN(a) && Number.isNaN(b));
}

function linePrimitiveVecEqual(
  a: { x: number; y: number; z: number },
  b: { x: number; y: number; z: number },
): boolean {
  return sameNumber(a.x, b.x) && sameNumber(a.y, b.y) && sameNumber(a.z, b.z);
}

function linePrimitiveColorEqual(
  a: { r: number; g: number; b: number; a: number },
  b: { r: number; g: number; b: number; a: number },
): boolean {
  return (
    sameNumber(a.r, b.r) && sameNumber(a.g, b.g) && sameNumber(a.b, b.b) && sameNumber(a.a, b.a)
  );
}

function arraysEqual<T>(
  a: readonly T[],
  b: readonly T[],
  equal: (left: T, right: T) => boolean,
): boolean {
  if (a === b) {
    return true;
  }
  if (a.length !== b.length) {
    return false;
  }
  for (let i = 0; i < a.length; i++) {
    if (!equal(a[i]!, b[i]!)) {
      return false;
    }
  }
  return true;
}

type LineLayout = {
  isLoop: boolean;
  isSegments: boolean;
  useIndices: boolean;
  sequenceLength: number;
  segmentCount: number;
};

function lineLayoutForPrimitive(primitive: LinePrimitive): LineLayout {
  const isLoop = primitive.type === LineType.LINE_LOOP;
  const isSegments = primitive.type === LineType.LINE_LIST;
  const useIndices = primitive.indices.length > 0;
  const sequenceLength = useIndices ? primitive.indices.length : primitive.points.length;
  const segmentCount = isSegments
    ? Math.floor(sequenceLength / 2)
    : isLoop
      ? sequenceLength
      : Math.max(sequenceLength - 1, 0);
  return { isLoop, isSegments, useIndices, sequenceLength, segmentCount };
}

function sequenceIndex(primitive: LinePrimitive, index: number, layout: LineLayout): number {
  const wrapped = layout.isLoop && index === layout.sequenceLength ? 0 : index;
  return layout.useIndices ? primitive.indices[wrapped]! : wrapped;
}

function writeSegmentPositions(
  positions: Float32Array,
  primitive: LinePrimitive,
  layout: LineLayout,
): void {
  let offset = 0;
  for (let i = 0; i < layout.segmentCount; i++) {
    const startIndex = layout.isSegments ? i * 2 : i;
    const start = primitive.points[sequenceIndex(primitive, startIndex, layout)];
    const end = primitive.points[sequenceIndex(primitive, startIndex + 1, layout)];
    assert(start != undefined, "Line start point must exist");
    assert(end != undefined, "Line end point must exist");
    positions[offset++] = start.x;
    positions[offset++] = start.y;
    positions[offset++] = start.z;
    positions[offset++] = end.x;
    positions[offset++] = end.y;
    positions[offset++] = end.z;
  }
}

function writeVertexColors(
  colorsOut: Float32Array,
  primitive: LinePrimitive,
  vertexCount: number,
  layout: LineLayout,
): void {
  let offset = 0;
  for (let i = 0; i < vertexCount; i++) {
    const colorIndex = sequenceIndex(primitive, i, layout);
    const color = primitive.colors[colorIndex] ?? primitive.color;
    colorsOut[offset++] = SRGBToLinear(color.r);
    colorsOut[offset++] = SRGBToLinear(color.g);
    colorsOut[offset++] = SRGBToLinear(color.b);
    colorsOut[offset++] = color.a;
  }
}

function updateLineBounds(
  geometry: LineSegmentsGeometry | LineGeometry,
  positions: Float32Array,
  segmentCount: number,
): void {
  const box = geometry.boundingBox ?? new THREE.Box3();
  const sphere = geometry.boundingSphere ?? new THREE.Sphere();

  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  const usedFloats = segmentCount * POSITION_FLOATS_PER_SEGMENT;
  for (let i = 0; i < usedFloats; i += 3) {
    const x = positions[i]!;
    const y = positions[i + 1]!;
    const z = positions[i + 2]!;
    if (x < minX) {
      minX = x;
    }
    if (y < minY) {
      minY = y;
    }
    if (z < minZ) {
      minZ = z;
    }
    if (x > maxX) {
      maxX = x;
    }
    if (y > maxY) {
      maxY = y;
    }
    if (z > maxZ) {
      maxZ = z;
    }
  }
  box.min.set(minX, minY, minZ);
  box.max.set(maxX, maxY, maxZ);
  geometry.boundingBox = box;

  box.getCenter(sphere.center);
  let maxRadiusSq = 0;
  for (let i = 0; i < usedFloats; i += 3) {
    const dx = positions[i]! - sphere.center.x;
    const dy = positions[i + 1]! - sphere.center.y;
    const dz = positions[i + 2]! - sphere.center.z;
    const radiusSq = dx * dx + dy * dy + dz * dz;
    if (radiusSq > maxRadiusSq) {
      maxRadiusSq = radiusSq;
    }
  }
  sphere.radius = Math.sqrt(maxRadiusSq);
  geometry.boundingSphere = sphere;
}

class PickingMaterial extends LineMaterialWithAlphaVertex {
  public constructor() {
    super({
      worldUnits: false,
      vertexColors: false,
      linewidth: 0,
      transparent: false,
    });
    this.uniforms.objectId = { value: [NaN, NaN, NaN, NaN] };
  }

  public override onBeforeCompile(shader: THREE.Shader, renderer: THREE.WebGLRenderer): void {
    super.onBeforeCompile(shader, renderer);
    shader.fragmentShader = /* glsl */ `
      uniform vec4 objectId;
      void main() {
        gl_FragColor = objectId;
      }
    `;
  }
}
