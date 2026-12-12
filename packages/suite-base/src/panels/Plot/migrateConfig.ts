// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import { PlotConfig } from "./utils/config";

/**
 * Layouts saved before v1.32 enabled follow mode by setting `followingViewWidth`. The upstream
 * time-window refactor replaced that implicit behavior with an explicit `timeWindowMode`, so a
 * legacy config would otherwise be persisted as `fixed` and silently stop following playback.
 */
export function migratePlotConfig(config: PlotConfig): PlotConfig {
  // Persisted configs may predate the required field even though the current type requires it.
  const legacyConfig = config as Partial<PlotConfig>;
  if (legacyConfig.timeWindowMode == undefined && legacyConfig.followingViewWidth != undefined) {
    return { ...config, timeWindowMode: "sliding" };
  }
  return config;
}
