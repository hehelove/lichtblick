// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { LinePrimitive, LineType, SceneEntity, Vector3 } from "@foxglove/schemas";

export function point(x: number, y = 0, z = 0): Vector3 {
  return { x, y, z };
}

export function makeLine(overrides: Partial<LinePrimitive> = {}): LinePrimitive {
  return {
    type: LineType.LINE_STRIP,
    pose: {
      position: point(0),
      orientation: { x: 0, y: 0, z: 0, w: 1 },
    },
    thickness: 2,
    scale_invariant: true,
    points: [point(0), point(1)],
    color: { r: 1, g: 0, b: 0, a: 1 },
    colors: [],
    indices: [],
    ...overrides,
  };
}

export function makeSceneEntity(overrides: Partial<SceneEntity> = {}): SceneEntity {
  return {
    timestamp: { sec: 1, nsec: 0 },
    frame_id: "world",
    id: "entity",
    lifetime: { sec: 0, nsec: 0 },
    frame_locked: true,
    metadata: [],
    arrows: [],
    cubes: [],
    spheres: [],
    cylinders: [],
    lines: [],
    triangles: [],
    texts: [],
    models: [],
    ...overrides,
  };
}
