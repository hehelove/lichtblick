// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import { DEFAULT_PLOT_CONFIG } from "./constants";
import { migratePlotConfig } from "./migrateConfig";
import { PlotConfig } from "./utils/config";

describe("migratePlotConfig", () => {
  it("treats a legacy followingViewWidth config as a sliding time window", () => {
    const legacy = { ...DEFAULT_PLOT_CONFIG, followingViewWidth: 5 } as PlotConfig;
    delete (legacy as Partial<PlotConfig>).timeWindowMode;

    expect(migratePlotConfig(legacy).timeWindowMode).toBe("sliding");
  });

  it("preserves an explicit time window mode", () => {
    const config = {
      ...DEFAULT_PLOT_CONFIG,
      followingViewWidth: 5,
      timeWindowMode: "fixed",
    } as PlotConfig;

    expect(migratePlotConfig(config)).toBe(config);
  });

  it("returns the original config when there is nothing to migrate", () => {
    const config = { ...DEFAULT_PLOT_CONFIG } as PlotConfig;

    expect(migratePlotConfig(config)).toBe(config);
  });
});
