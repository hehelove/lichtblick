// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

/**
 * Application configuration constants.
 * Centralizes all environment variables and build-time constants.
 */

// Global variables defined by webpack DefinePlugin
declare const API_URL: string | undefined;
declare const LICHTBLICK_SUITE_VERSION: string | undefined;
declare const DEV_WORKSPACE: string | undefined;
declare const OTLP_ENDPOINT: string | undefined;
declare const LAYOUT_FAVORITES_ENABLED: string | undefined;

// Safe without DefinePlugin (desktop builds) because `typeof` on an undeclared identifier is valid.
const layoutFavoritesEnabled =
  typeof LAYOUT_FAVORITES_ENABLED !== "undefined" && LAYOUT_FAVORITES_ENABLED === "true";

export const APP_CONFIG = {
  /**
   * API base URL for HTTP requests
   */
  apiUrl: API_URL,

  /**
   * Application version
   */
  version: LICHTBLICK_SUITE_VERSION ?? "unknown",

  /**
   * Development workspace prefix (for local storage keys)
   */
  devWorkspace: DEV_WORKSPACE ?? "",

  /**
   * Base URL of the OTLP/HTTP collector for OpenTelemetry logs, e.g. http://localhost:4318.
   * Undefined disables telemetry
   */
  otlpEndpoint: OTLP_ENDPOINT,

  /**
   * Enables remote favorite layouts. Requires backend support for
   * `profile/favorite-layouts`; disabled by default so deployments without that contract do not
   * issue failing requests or change the startup layout priority.
   */
  layoutFavoritesEnabled,
} as const;
