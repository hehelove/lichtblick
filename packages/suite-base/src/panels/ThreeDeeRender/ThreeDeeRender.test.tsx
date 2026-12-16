/** @jest-environment jsdom */

// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import "@testing-library/jest-dom";
import { act, render, waitFor } from "@testing-library/react";

import { SubscribeMessageRangeArgs, Topic } from "@lichtblick/suite";
import MockMessagePipelineProvider from "@lichtblick/suite-base/components/MessagePipeline/MockMessagePipelineProvider";
import { BuiltinPanelExtensionContext } from "@lichtblick/suite-base/components/PanelExtensionAdapter";
import { useAnalytics } from "@lichtblick/suite-base/context/AnalyticsContext";
import {
  DEFAULT_FOLLOW_MODE,
  MAX_TRANSFORM_MESSAGES,
} from "@lichtblick/suite-base/panels/ThreeDeeRender/constants";
import type { MessageEvent } from "@lichtblick/suite-base/players/types";
import MessageEventBuilder from "@lichtblick/suite-base/testing/builders/MessageEventBuilder";
import RenderStateBuilder from "@lichtblick/suite-base/testing/builders/RenderStateBuilder";

import { Renderer } from "./Renderer";
import { ThreeDeeRender } from "./ThreeDeeRender";
import { DEFAULT_CAMERA_STATE } from "./camera";
import type { InterfaceMode, ThreeDeeRenderProps } from "./types";

// three.js modules
jest.mock("./ModelCache", () => ({
  ModelCache: jest.fn(),
}));

jest.mock("./SceneExtensionConfig", () => ({
  DEFAULT_SCENE_EXTENSION_CONFIG: {},
}));

jest.mock("@lichtblick/suite-base/context/AnalyticsContext", () => ({
  useAnalytics: jest.fn(),
}));

const createMockRenderer = (overrides?: Record<string, any>) => {
  const listeners = new Map<string, Set<(...args: any[]) => void>>();
  const defaultRenderer = {
    dispose: jest.fn(),
    config: {},
    setTopics: jest.fn(),
    setColorCorrections: jest.fn(),
    setParameters: jest.fn(),
    setCurrentTime: jest.fn(),
    handleSeek: jest.fn(),
    setColorScheme: jest.fn(),
    handleAllFramesMessages: jest.fn(),
    addMessageEvent: jest.fn(),
    setSynchronizedTopics: jest.fn(),
    setCameraState: jest.fn(),
    getCameraState: jest.fn().mockReturnValue(undefined),
    animationFrame: jest.fn(),
    addListener: jest.fn((event: string, listener: (...args: any[]) => void) => {
      if (!listeners.has(event)) {
        listeners.set(event, new Set());
      }
      listeners.get(event)!.add(listener);
    }),
    removeListener: jest.fn((event: string, listener: (...args: any[]) => void) => {
      listeners.get(event)?.delete(listener);
    }),
    emit: (event: string, ...args: unknown[]) => {
      listeners.get(event)?.forEach((listener) => {
        listener(...args);
      });
    },
    topicSubscriptions: new Map(),
    schemaSubscriptions: new Map(),
    settings: {
      handleAction: jest.fn(),
      tree: jest.fn().mockReturnValue({}),
      errors: {
        on: jest.fn(),
        off: jest.fn(),
      },
    },
    getDropStatus: jest.fn(),
    handleDrop: jest.fn(),
    setAnalytics: jest.fn(),
    setCustomCameraModels: jest.fn(),
    setCameraSyncError: jest.fn(),
    followFrameId: "base_link",
    ros: false,
    currentTime: undefined,
    measurementTool: {
      addEventListener: jest.fn(),
      removeEventListener: jest.fn(),
      startMeasuring: jest.fn(),
      stopMeasuring: jest.fn(),
    },
    publishClickTool: {
      addEventListener: jest.fn(),
      removeEventListener: jest.fn(),
      start: jest.fn(),
      stop: jest.fn(),
      setPublishClickType: jest.fn(),
      publishClickType: "point",
    },
    settleVideoDecodes: jest.fn().mockResolvedValue(undefined),
  };

  return { ...defaultRenderer, ...overrides };
};

jest.mock("./Renderer", () => ({
  Renderer: jest.fn().mockImplementation(() => createMockRenderer()),
}));

jest.mock("@lichtblick/suite-base/theme/ThemeProvider", () => ({
  __esModule: true,
  default: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

jest.mock("./RendererOverlay", () => ({
  RendererOverlay: () => <div data-testid="renderer-overlay">Renderer Overlay</div>,
}));

const createMockContext = (
  overrides: Partial<BuiltinPanelExtensionContext> = {},
): BuiltinPanelExtensionContext => {
  return {
    initialState: {},
    saveState: jest.fn(),
    watch: jest.fn(),
    onRender: undefined,
    subscribe: jest.fn(),
    unsubscribeAll: jest.fn(),
    updatePanelSettingsEditor: jest.fn(),
    setDefaultPanelTitle: jest.fn(),
    unstable_fetchAsset: jest.fn(),
    unstable_setMessagePathDropConfig: jest.fn(),
    subscribeMessageRange: jest.fn(),
    unstable_setAlert: jest.fn(),
    dataSourceProfile: "ros1",
    layout: {
      addPanel: jest.fn(),
    },
    setVariable: jest.fn(),
    setSharedPanelState: jest.fn(),
    advertise: jest.fn(),
    unadvertise: jest.fn(),
    publish: jest.fn(),
    subscribeAppSettings: jest.fn(),
    ...overrides,
  } as BuiltinPanelExtensionContext;
};

function buildTfMessages({
  topic = "/tf",
  count,
  startSec = 100,
  startNsec = 0,
  schemaName = "tf2_msgs/TFMessage",
  sizeInBytes = 100,
}: {
  count: number;
  topic?: string;
  startSec?: number;
  startNsec?: number;
  schemaName?: string;
  sizeInBytes?: number;
}): MessageEvent[] {
  return Array.from({ length: count }, (_, i) =>
    MessageEventBuilder.messageEvent({
      topic,
      message: { transforms: [] },
      schemaName,
      sizeInBytes,
      receiveTime: {
        sec: startSec,
        nsec: startNsec + i,
      },
    }),
  );
}

describe("ThreeDeeRender", () => {
  const mockAnalytics = { logEvent: jest.fn() };
  const mockedRenderer = jest.mocked(Renderer);

  const setup = (
    propsOverrides?: Partial<Omit<ThreeDeeRenderProps, "context">>,
    contextOrOverrides?: BuiltinPanelExtensionContext | Partial<BuiltinPanelExtensionContext>,
  ): ThreeDeeRenderProps => {
    // If contextOrOverrides has 'onRender' property (even if undefined), treat it as a full context
    const context =
      contextOrOverrides && "watch" in contextOrOverrides && "subscribe" in contextOrOverrides
        ? (contextOrOverrides as BuiltinPanelExtensionContext)
        : createMockContext(contextOrOverrides);
    return {
      context,
      interfaceMode: "3d",
      testOptions: {},
      customCameraModels: new Map(),
      getMetadata: () => [],
      ...propsOverrides,
    };
  };

  beforeEach(() => {
    jest.clearAllMocks();
    (useAnalytics as jest.Mock).mockReturnValue(mockAnalytics);

    // WebGL context
    HTMLCanvasElement.prototype.getContext = jest.fn().mockReturnValue({
      canvas: document.createElement("canvas"),
      drawArrays: jest.fn(),
      clearColor: jest.fn(),
      clear: jest.fn(),
      viewport: jest.fn(),
    });
  });

  it("renders without crashing", () => {
    // Given
    const props = setup();

    // When
    const { container } = render(
      <MockMessagePipelineProvider>
        <ThreeDeeRender {...props} />
      </MockMessagePipelineProvider>,
    );

    // Then
    expect(container).toBeInTheDocument();
  });

  it("renders a canvas element", () => {
    // Given
    const props = setup();

    // When
    const { container } = render(
      <MockMessagePipelineProvider>
        <ThreeDeeRender {...props} />
      </MockMessagePipelineProvider>,
    );

    // Then
    const canvas = container.querySelector("canvas");
    expect(canvas).toBeInTheDocument();
  });

  it("renders the RendererOverlay component", () => {
    const props = setup();

    const { getByTestId } = render(
      <MockMessagePipelineProvider>
        <ThreeDeeRender {...props} />
      </MockMessagePipelineProvider>,
    );
    expect(getByTestId("renderer-overlay")).toBeInTheDocument();
  });

  it("renders without a MessagePipelineProvider (sync root parity)", () => {
    // The panel mounts inside createSyncRoot, a separate React root whose only
    // ancestors are CaptureErrorBoundary and ForwardAnalyticsContextProvider.
    // Regression: reading pipeline data through useMessagePipeline here crashed
    // every 3D/Image panel at mount ("useGuaranteedContext got null").
    const props = setup();

    const { container } = render(<ThreeDeeRender {...props} />);

    expect(container).toBeInTheDocument();
  });

  it("initializes with default camera state when no initial state is provided", () => {
    // Given
    const props = setup();

    // When
    const { container } = render(
      <MockMessagePipelineProvider>
        <ThreeDeeRender {...props} />
      </MockMessagePipelineProvider>,
    );
    expect(container).toBeInTheDocument();

    // Then
    expect(mockedRenderer).toHaveBeenCalled();
    const rendererConfig = mockedRenderer.mock.calls[0]?.[0]?.config;
    expect(rendererConfig?.cameraState).toMatchObject(DEFAULT_CAMERA_STATE);
    expect(rendererConfig?.followMode).toBe(DEFAULT_FOLLOW_MODE);
    expect(rendererConfig?.followTf).toBeUndefined();
  });

  it("initializes with custom camera state when an initial state is provided", () => {
    // Given
    const customCameraState = {
      cameraState: {
        perspective: true,
        distance: 10,
        far: 1000,
        fovy: 50,
        near: 0.5,
        phi: 45,
        thetaOffset: 90,
        target: [0, 0, 0],
        targetOffset: [0, 0, 0],
        targetOrientation: [0, 0, 0, 1],
      },
      followMode: "follow-position" as const,
      followTf: "base_link",
    };
    const props = setup({}, { initialState: customCameraState });

    // When
    const { container } = render(
      <MockMessagePipelineProvider>
        <ThreeDeeRender {...props} />
      </MockMessagePipelineProvider>,
    );

    // Then
    expect(container).toBeInTheDocument();

    expect(mockedRenderer).toHaveBeenCalled();
    const rendererConfig = mockedRenderer.mock.calls[0]?.[0]?.config;
    expect(rendererConfig?.cameraState).toEqual(customCameraState.cameraState);
    expect(rendererConfig?.followMode).toBe(customCameraState.followMode);
    expect(rendererConfig?.followTf).toBe(customCameraState.followTf);
  });

  it("initializes with image interface mode", () => {
    // Given
    const initialState = {
      interfaceMode: "image" as InterfaceMode,
    };
    const props = setup({ ...initialState });

    // When
    const { container } = render(
      <MockMessagePipelineProvider>
        <ThreeDeeRender {...props} />
      </MockMessagePipelineProvider>,
    );

    // Then
    expect(container).toBeInTheDocument();
    expect(mockedRenderer).toHaveBeenCalled();
    const rendererCall = mockedRenderer.mock.calls[0]?.[0];
    expect(rendererCall?.interfaceMode).toBe(initialState.interfaceMode);
  });

  it("passes custom scene extensions to renderer", () => {
    const customSceneExtensions = {
      extensionsById: {
        "foxglove.SceneSettings": {
          init: (renderer: any) => renderer,
          supportedInterfaceModes: ["3d" as const],
        },
      },
    };
    const props = setup({ customSceneExtensions });

    const { container } = render(
      <MockMessagePipelineProvider>
        <ThreeDeeRender {...props} />
      </MockMessagePipelineProvider>,
    );
    expect(container).toBeInTheDocument();

    expect(mockedRenderer).toHaveBeenCalled();
    const rendererCall = mockedRenderer.mock.calls[0]?.[0];
    expect(rendererCall?.sceneExtensionConfig).toMatchObject(customSceneExtensions);
  });

  it("renders with custom camera models", () => {
    const mockCameraModelBuilder = (info: any) => ({
      width: info.width,
      height: info.height,
      fx: 100,
      fy: 100,
      cx: 50,
      cy: 50,
      projectPixelTo3dPlane: jest.fn(),
      projectPixelTo3dRay: jest.fn(),
    });

    const customCameraModels = new Map([
      [
        "custom_test_model",
        { extensionId: "test-extension", modelBuilder: mockCameraModelBuilder },
      ],
    ]);

    const props = setup({ customCameraModels });

    const { container } = render(
      <MockMessagePipelineProvider>
        <ThreeDeeRender {...props} />
      </MockMessagePipelineProvider>,
    );
    expect(container).toBeInTheDocument();
    expect(mockedRenderer).toHaveBeenCalled();
    const rendererCall = mockedRenderer.mock.calls[0]?.[0];
    expect(rendererCall?.customCameraModels).toBe(customCameraModels);
  });

  describe("seek render barrier", () => {
    function deferred<T>() {
      let resolve!: (value: T | PromiseLike<T>) => void;
      let reject!: (reason?: unknown) => void;
      const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
      });
      return { promise, resolve, reject };
    }
    it("invokes done immediately for non-seek frames", async () => {
      const customRendererInstance = createMockRenderer();
      jest.mocked(Renderer).mockImplementationOnce(() => customRendererInstance as any);

      const mockContext = createMockContext();
      const props = setup({}, mockContext);
      render(
        <MockMessagePipelineProvider>
          <ThreeDeeRender {...props} />
        </MockMessagePipelineProvider>,
      );

      await waitFor(() => {
        expect(mockContext.onRender).toBeDefined();
      });

      const done = jest.fn();
      act(() => {
        mockContext.onRender!(
          {
            topics: [],
            currentFrame: [],
            currentTime: { sec: 0, nsec: 1 },
          },
          done,
        );
      });

      await waitFor(() => {
        expect(done).toHaveBeenCalledTimes(1);
      });
      expect(customRendererInstance.settleVideoDecodes).not.toHaveBeenCalled();
    });

    it("defers done on seek frames until video decode settles", async () => {
      const settle = deferred<void>();
      const customRendererInstance = createMockRenderer({
        settleVideoDecodes: jest.fn().mockImplementation(async () => {
          await settle.promise;
        }),
      });
      jest.mocked(Renderer).mockImplementationOnce(() => customRendererInstance as any);

      const mockContext = createMockContext();
      const props = setup({}, mockContext);
      render(
        <MockMessagePipelineProvider>
          <ThreeDeeRender {...props} />
        </MockMessagePipelineProvider>,
      );

      await waitFor(() => {
        expect(mockContext.onRender).toBeDefined();
      });

      const done = jest.fn();
      act(() => {
        mockContext.onRender!(
          {
            topics: [],
            currentFrame: [],
            currentTime: { sec: 0, nsec: 2 },
            didSeek: true,
          },
          done,
        );
      });

      await waitFor(() => {
        expect(customRendererInstance.settleVideoDecodes).toHaveBeenCalledTimes(1);
      });
      expect(done).not.toHaveBeenCalled();

      await act(async () => {
        settle.resolve();
        await settle.promise;
      });

      expect(done).toHaveBeenCalledTimes(1);
    });

    it("releases done when settleVideoDecodes rejects", async () => {
      const settle = deferred<void>();
      const customRendererInstance = createMockRenderer({
        settleVideoDecodes: jest.fn().mockImplementation(async () => {
          await settle.promise;
        }),
      });
      jest.mocked(Renderer).mockImplementationOnce(() => customRendererInstance as any);

      const mockContext = createMockContext();
      const props = setup({}, mockContext);
      render(
        <MockMessagePipelineProvider>
          <ThreeDeeRender {...props} />
        </MockMessagePipelineProvider>,
      );

      await waitFor(() => {
        expect(mockContext.onRender).toBeDefined();
      });

      const done = jest.fn();
      act(() => {
        mockContext.onRender!(
          {
            topics: [],
            currentFrame: [],
            currentTime: { sec: 0, nsec: 3 },
            didSeek: true,
          },
          done,
        );
      });

      await waitFor(() => {
        expect(customRendererInstance.settleVideoDecodes).toHaveBeenCalledTimes(1);
      });
      expect(done).not.toHaveBeenCalled();

      await act(async () => {
        settle.reject(new Error("decode failed"));
        await Promise.resolve();
      });

      expect(done).toHaveBeenCalledTimes(1);
    });
  });

  it("目标回收时同步清理默认和自定义的选中变量", () => {
    const instance = createMockRenderer();
    mockedRenderer.mockImplementationOnce(() => instance as unknown as Renderer);
    const props = setup();
    render(
      <MockMessagePipelineProvider>
        <ThreeDeeRender {...props} />
      </MockMessagePipelineProvider>,
    );

    act(() => {
      instance.emit("selectedRenderable", {
        renderable: { idFromMessage: () => "a", selectedIdVariable: () => "tracked_id" },
      });
    });
    expect(props.context.setVariable).toHaveBeenCalledWith("tracked_id", "a");
    expect(props.context.setVariable).toHaveBeenCalledWith("selected_id", "a");
    act(() => {
      instance.emit("selectedRenderable", undefined);
    });
    expect(props.context.setVariable).toHaveBeenCalledWith("tracked_id", undefined);
    expect(props.context.setVariable).toHaveBeenCalledWith("selected_id", undefined);
  });

  describe("transform topic preloading", () => {
    const mockUnsubscribe = jest.fn();
    const createPreloadingContext = (overrides?: {
      onSubscribe?: (args: any) => (() => void) | void;
      initialState?: any;
    }) => {
      return createMockContext({
        initialState: {
          scene: {
            transforms: {
              enablePreloading: true,
            },
          },
          topics: {
            "/tf": { visible: true },
            "/tf_static": { visible: true },
            "/new_topic": { visible: true },
          },
          ...overrides?.initialState,
        },
        subscribeMessageRange: jest.fn((args: any) => {
          const customUnsubscribe = overrides?.onSubscribe?.(args);
          return customUnsubscribe ?? mockUnsubscribe;
        }),
      });
    };

    it("does not trigger if transform preloading is disabled", async () => {
      // Given
      const customRendererInstance = createMockRenderer({
        schemaSubscriptions: new Map([
          [
            "tf2_msgs/TFMessage",
            [
              {
                preload: false,
              },
            ],
          ],
        ]),
      });
      const topics = [
        RenderStateBuilder.topic({ name: "/tf", schemaName: "tf2_msgs/TFMessage" }),
        RenderStateBuilder.topic({ name: "/other", schemaName: "std_msgs/String" }),
      ];
      jest.mocked(Renderer).mockImplementationOnce(() => customRendererInstance as any);

      const mockContext = createPreloadingContext({
        onSubscribe: () => mockUnsubscribe,
      });

      const props = setup({}, mockContext);

      // When
      render(
        <MockMessagePipelineProvider>
          <ThreeDeeRender {...props} />
        </MockMessagePipelineProvider>,
      );

      await waitFor(() => {
        expect(customRendererInstance.setTopics).toBeDefined();
        expect(mockContext.onRender).toBeDefined();
      });

      act(() => {
        mockContext.onRender!(
          {
            topics,
          },
          jest.fn(),
        );
      });

      await waitFor(() => {
        expect(customRendererInstance.setTopics).toHaveBeenCalledWith(topics);
      });

      // Then
      expect(mockContext.subscribeMessageRange).toHaveBeenCalledTimes(0);
      expect(mockUnsubscribe).not.toHaveBeenCalled();
    });

    it("triggers re-subscription when preload topics change", async () => {
      // Given
      const customRendererInstance = createMockRenderer({
        schemaSubscriptions: new Map([["tf2_msgs/TFMessage", [{ preload: true }]]]),
      });

      jest.mocked(Renderer).mockImplementationOnce(() => customRendererInstance as any);

      const mockContext = createPreloadingContext({
        onSubscribe: () => mockUnsubscribe,
      });

      const props = setup({}, mockContext);
      const topics = [
        RenderStateBuilder.topic({ name: "/tf", schemaName: "tf2_msgs/TFMessage" }),
        RenderStateBuilder.topic({ name: "/other", schemaName: "std_msgs/String" }),
      ];
      const { rerender } = render(
        <MockMessagePipelineProvider>
          <ThreeDeeRender {...props} />
        </MockMessagePipelineProvider>,
      );
      await waitFor(() => {
        expect(customRendererInstance.setTopics).toBeDefined();
        expect(mockContext.onRender).toBeDefined();
      });

      act(() => {
        mockContext.onRender!({ topics }, jest.fn());
      });

      await waitFor(() => {
        expect(customRendererInstance.setTopics).toHaveBeenCalledWith(topics);
      });

      expect(mockContext.subscribeMessageRange).toHaveBeenCalledTimes(1);
      expect(mockUnsubscribe).not.toHaveBeenCalled();

      // When
      const newTopics = [
        ...topics,
        RenderStateBuilder.topic(
          RenderStateBuilder.topic({ name: "/new_topic", schemaName: "tf2_msgs/TFMessage" }),
        ),
      ];

      act(() => {
        mockContext.onRender!({ topics: newTopics }, jest.fn());
      });

      rerender(
        <MockMessagePipelineProvider>
          <ThreeDeeRender {...props} />
        </MockMessagePipelineProvider>,
      );

      // Then
      // subscribeMessageRange was called 3 times:
      // 1 call for /tf, After adding /new_topic: 2 more calls (for both /tf and /new_topic)
      expect(mockContext.subscribeMessageRange).toHaveBeenCalledTimes(3);
      expect(mockUnsubscribe).toHaveBeenCalled();
    });

    it("does not trigger re-subscription when non-preload topics change", async () => {
      // Given
      const customRendererInstance = createMockRenderer({
        schemaSubscriptions: new Map([["tf2_msgs/TFMessage", [{ preload: true }]]]),
      });

      jest.mocked(Renderer).mockImplementationOnce(() => customRendererInstance as any);

      const mockContext = createPreloadingContext({
        onSubscribe: () => mockUnsubscribe,
      });

      const props = setup({}, mockContext);
      const topics = [
        RenderStateBuilder.topic({ name: "/tf", schemaName: "tf2_msgs/TFMessage" }),
        RenderStateBuilder.topic({ name: "/other", schemaName: "std_msgs/String" }),
      ];
      const { rerender } = render(
        <MockMessagePipelineProvider>
          <ThreeDeeRender {...props} />
        </MockMessagePipelineProvider>,
      );
      await waitFor(() => {
        expect(customRendererInstance.setTopics).toBeDefined();
        expect(mockContext.onRender).toBeDefined();
      });

      // Set initial topics to trigger subscription
      act(() => {
        mockContext.onRender!({ topics }, jest.fn());
      });

      await waitFor(() => {
        expect(customRendererInstance.setTopics).toHaveBeenCalledWith(topics);
      });

      expect(mockContext.subscribeMessageRange).toHaveBeenCalledTimes(1);
      expect(mockUnsubscribe).not.toHaveBeenCalled();

      // When
      // Add a non-preload topic (this shouldn't trigger the useLayoutEffect to re-run)
      const newTopics: Topic[] = [
        ...topics,
        RenderStateBuilder.topic(
          RenderStateBuilder.topic({ name: "/new_topic", schemaName: "std_msgs/String" }),
        ),
      ];

      act(() => {
        mockContext.onRender!({ topics: newTopics }, jest.fn());
      });

      rerender(
        <MockMessagePipelineProvider>
          <ThreeDeeRender {...props} />
        </MockMessagePipelineProvider>,
      );

      // Then
      // subscribeMessageRange was not called again
      expect(mockContext.subscribeMessageRange).toHaveBeenCalledTimes(1);
      expect(mockUnsubscribe).not.toHaveBeenCalled();
    });

    describe("cleans up subscriptions", () => {
      it("on preload setting disabled", async () => {
        // Given
        const customRendererInstance = createMockRenderer({
          schemaSubscriptions: new Map([["tf2_msgs/TFMessage", [{ preload: true }]]]),
        });

        jest.mocked(Renderer).mockImplementationOnce(() => customRendererInstance as any);

        const mockContext = createPreloadingContext({
          onSubscribe: () => mockUnsubscribe,
        });

        const props = setup({}, mockContext);
        const topics = [
          RenderStateBuilder.topic({ name: "/tf", schemaName: "tf2_msgs/TFMessage" }),
        ];
        render(
          <MockMessagePipelineProvider>
            <ThreeDeeRender {...props} />
          </MockMessagePipelineProvider>,
        );
        await waitFor(() => {
          expect(customRendererInstance.setTopics).toBeDefined();
          expect(mockContext.onRender).toBeDefined();
        });

        act(() => {
          mockContext.onRender!({ topics }, jest.fn());
        });

        await waitFor(() => {
          expect(customRendererInstance.setTopics).toHaveBeenCalledWith(topics);
        });

        expect(mockContext.subscribeMessageRange).toHaveBeenCalledTimes(1);
        expect(mockUnsubscribe).not.toHaveBeenCalled();

        // When
        const newTopics = [RenderStateBuilder.topic({ schemaName: "std_msgs/String" })];

        act(() => {
          mockContext.onRender!({ topics: newTopics }, jest.fn());
        });

        // Then
        expect(mockUnsubscribe).toHaveBeenCalled();
      });

      it("on unmount", async () => {
        // Given
        const customRendererInstance = createMockRenderer({
          schemaSubscriptions: new Map([
            [
              "tf2_msgs/TFMessage",
              [
                {
                  preload: true,
                },
              ],
            ],
          ]),
        });

        jest.mocked(Renderer).mockImplementationOnce(() => customRendererInstance as any);

        const mockContext = createPreloadingContext({
          onSubscribe: () => mockUnsubscribe,
        });

        const props = setup({}, mockContext);
        const topics = [
          RenderStateBuilder.topic({ name: "/tf", schemaName: "tf2_msgs/TFMessage" }),
        ];
        const { unmount } = render(
          <MockMessagePipelineProvider>
            <ThreeDeeRender {...props} />
          </MockMessagePipelineProvider>,
        );
        await waitFor(() => {
          expect(customRendererInstance.setTopics).toBeDefined();
          expect(mockContext.onRender).toBeDefined();
        });

        // When
        act(() => {
          mockContext.onRender!(
            {
              topics,
            },
            jest.fn(),
          );
        });

        await waitFor(() => {
          expect(customRendererInstance.setTopics).toHaveBeenCalledWith(topics);
        });

        expect(mockContext.subscribeMessageRange).toHaveBeenCalledTimes(1);
        expect(mockUnsubscribe).not.toHaveBeenCalled();

        // When
        unmount();

        // Then
        expect(mockUnsubscribe).toHaveBeenCalled();
      });
    });

    it("trims messages to MAX_TRANSFORM_MESSAGES and keeps oldest", async () => {
      // Given
      const topicName = "/tf";
      const totalMessages = MAX_TRANSFORM_MESSAGES + 5;
      const messages = buildTfMessages({
        topic: topicName,
        count: totalMessages,
      });

      const topics = [
        RenderStateBuilder.topic({ name: topicName, schemaName: "tf2_msgs/TFMessage" }),
      ];

      const mockBatchIterator = {
        async *[Symbol.asyncIterator]() {
          yield messages;
        },
      };

      const customRendererInstance = createMockRenderer({
        schemaSubscriptions: new Map([["tf2_msgs/TFMessage", [{ preload: true }]]]),
      });

      jest.mocked(Renderer).mockImplementationOnce(() => customRendererInstance as any);

      const mockContext = createPreloadingContext({
        onSubscribe: (args: any) => {
          void args.onNewRangeIterator?.(mockBatchIterator);
        },
      });

      const props = setup({}, mockContext);

      // When
      render(
        <MockMessagePipelineProvider>
          <ThreeDeeRender {...props} />
        </MockMessagePipelineProvider>,
      );

      await waitFor(() => {
        expect(customRendererInstance.setTopics).toBeDefined();
        expect(mockContext.onRender).toBeDefined();
      });

      act(() => {
        mockContext.onRender!(
          {
            topics,
            currentFrame: [],
            currentTime: { sec: 100, nsec: 0 },
          },
          jest.fn(),
        );
      });

      await waitFor(
        () => {
          expect(customRendererInstance.handleAllFramesMessages).toHaveBeenCalled();
          const handleAllFrames = customRendererInstance.handleAllFramesMessages.mock.calls;
          // Get the last call which should have the actual messages
          const lastCall = handleAllFrames[handleAllFrames.length - 1];
          const trimmedMessages = lastCall?.[0];
          expect(trimmedMessages).toBeDefined();
          expect(trimmedMessages.length).toBeGreaterThan(0);
        },
        { timeout: 2000 },
      );

      const handleAllFrames = customRendererInstance.handleAllFramesMessages.mock.calls;
      const lastCall = handleAllFrames[handleAllFrames.length - 1];
      const trimmedMessages = lastCall?.[0];

      // Then
      expect(trimmedMessages).toHaveLength(MAX_TRANSFORM_MESSAGES);

      // Verify the FIRST (oldest) messages were kept
      expect(trimmedMessages[0].receiveTime).toEqual({ sec: 100, nsec: 0 });
      expect(trimmedMessages[MAX_TRANSFORM_MESSAGES - 1].receiveTime).toEqual({
        sec: 100,
        nsec: MAX_TRANSFORM_MESSAGES - 1,
      });
    });

    it.each([
      [10, 10],
      [1000.5, 1000],
      [-1, MAX_TRANSFORM_MESSAGES],
      [Number.NaN, MAX_TRANSFORM_MESSAGES],
      [100000, 50000],
    ])("布局中的 TF 预加载上限 %p 实际保留 %p 条消息", async (configured, customMaxMessages) => {
      // Given
      const totalMessages = customMaxMessages + 5;
      const topicName = "/tf";
      const messages = buildTfMessages({
        topic: topicName,
        count: totalMessages,
      });

      const topics = [
        RenderStateBuilder.topic({ name: topicName, schemaName: "tf2_msgs/TFMessage" }),
      ];

      const mockBatchIterator = {
        async *[Symbol.asyncIterator]() {
          yield messages;
        },
      };

      const customRendererInstance = createMockRenderer({
        schemaSubscriptions: new Map([["tf2_msgs/TFMessage", [{ preload: true }]]]),
      });

      jest.mocked(Renderer).mockImplementationOnce(() => customRendererInstance as any);

      const mockContext = createPreloadingContext({
        initialState: {
          scene: {
            transforms: {
              enablePreloading: true,
              maxPreloadMessages: configured,
            },
          },
          topics: {
            "/tf": { visible: true },
          },
        },
        onSubscribe: (args: any) => {
          void args.onNewRangeIterator?.(mockBatchIterator);
        },
      });

      const props = setup({}, mockContext);

      // When
      render(
        <MockMessagePipelineProvider>
          <ThreeDeeRender {...props} />
        </MockMessagePipelineProvider>,
      );

      await waitFor(() => {
        expect(customRendererInstance.setTopics).toBeDefined();
        expect(mockContext.onRender).toBeDefined();
      });

      act(() => {
        mockContext.onRender!(
          {
            topics,
            currentFrame: [],
            currentTime: { sec: 100, nsec: 0 },
          },
          jest.fn(),
        );
      });

      await waitFor(
        () => {
          expect(customRendererInstance.handleAllFramesMessages).toHaveBeenCalled();
          const handleAllFrames = customRendererInstance.handleAllFramesMessages.mock.calls;
          const lastCall = handleAllFrames[handleAllFrames.length - 1];
          const trimmedMessages = lastCall?.[0];
          expect(trimmedMessages).toBeDefined();
          expect(trimmedMessages.length).toBeGreaterThan(0);
        },
        { timeout: 2000 },
      );

      const handleAllFrames = customRendererInstance.handleAllFramesMessages.mock.calls;
      const lastCall = handleAllFrames[handleAllFrames.length - 1];
      const trimmedMessages = lastCall?.[0];

      // Then
      expect(trimmedMessages).toHaveLength(customMaxMessages);
    });

    it("updates loading indicator during progressive loading", async () => {
      // Given
      const topicName = "/tf";

      const messages1 = buildTfMessages({
        topic: topicName,
        count: 5,
      });

      const messages2 = buildTfMessages({
        topic: topicName,
        count: 5,
        startNsec: 100,
      });

      const topics = [
        RenderStateBuilder.topic({ name: topicName, schemaName: "tf2_msgs/TFMessage" }),
      ];

      const mockBatchIterator = {
        async *[Symbol.asyncIterator]() {
          yield messages1;
          await new Promise((resolve) => setTimeout(resolve, 60)); // Wait for debounce
          yield messages2;
        },
      };

      const customRendererInstance = createMockRenderer({
        schemaSubscriptions: new Map([["tf2_msgs/TFMessage", [{ preload: true }]]]),
      });

      jest.mocked(Renderer).mockImplementationOnce(() => customRendererInstance as any);

      const mockContext = createPreloadingContext({
        initialState: {
          scene: {
            transforms: { enablePreloading: true },
            enableStats: true, // Enable stats to show loading indicator
          },
          topics: {
            [topicName]: { visible: true },
          },
        },
        onSubscribe: (args: any) => {
          void args.onNewRangeIterator?.(mockBatchIterator);
        },
      });

      const props = setup({}, mockContext);

      // When
      const { container } = render(
        <MockMessagePipelineProvider>
          <ThreeDeeRender {...props} />
        </MockMessagePipelineProvider>,
      );

      await waitFor(() => {
        expect(customRendererInstance.setTopics).toBeDefined();
        expect(mockContext.onRender).toBeDefined();
      });

      act(() => {
        mockContext.onRender!(
          {
            topics,
            currentFrame: [],
            currentTime: { sec: 100, nsec: 0 },
          },
          jest.fn(),
        );
      });

      // Then - Loading indicator should appear
      await waitFor(
        () => {
          const loadingElement = container.querySelector('[class*="loadingTransforms"]');
          expect(loadingElement).toBeInTheDocument();
        },
        { timeout: 2000 },
      );
    });

    it("clears allFrames when clearPreloadBuffer event is emitted", async () => {
      // Given
      const topicName = "/tf";
      const messages = buildTfMessages({
        topic: topicName,
        count: 100,
      });

      const topics = [
        RenderStateBuilder.topic({ name: topicName, schemaName: "tf2_msgs/TFMessage" }),
      ];

      const mockBatchIterator = {
        async *[Symbol.asyncIterator]() {
          yield messages;
        },
      };

      const customRendererInstance = createMockRenderer({
        schemaSubscriptions: new Map([["tf2_msgs/TFMessage", [{ preload: true }]]]),
      });

      jest.mocked(Renderer).mockImplementationOnce(() => customRendererInstance as any);

      const mockContext = createPreloadingContext({
        onSubscribe: (args: any) => {
          void args.onNewRangeIterator?.(mockBatchIterator);
        },
      });

      const props = setup({}, mockContext);

      // When
      render(
        <MockMessagePipelineProvider>
          <ThreeDeeRender {...props} />
        </MockMessagePipelineProvider>,
      );

      await waitFor(() => {
        expect(customRendererInstance.setTopics).toBeDefined();
        expect(mockContext.onRender).toBeDefined();
      });

      act(() => {
        mockContext.onRender!(
          {
            topics,
            currentFrame: [],
            currentTime: { sec: 100, nsec: 0 },
          },
          jest.fn(),
        );
      });

      // Wait for initial load
      await waitFor(
        () => {
          expect(customRendererInstance.handleAllFramesMessages).toHaveBeenCalled();
        },
        { timeout: 2000 },
      );

      // Reset the mock to track new calls
      customRendererInstance.handleAllFramesMessages.mockClear();
      (mockContext.subscribeMessageRange as jest.Mock).mockClear();

      // When - Emit clearPreloadBuffer event
      act(() => {
        customRendererInstance.emit("clearPreloadBuffer");
      });

      // Then - Should trigger reload
      await waitFor(
        () => {
          expect(mockContext.subscribeMessageRange).toHaveBeenCalled();
        },
        { timeout: 2000 },
      );
    });

    it("does not show loading indicator when render stats is disabled", async () => {
      // Given
      const topicName = "/tf";
      const messages = buildTfMessages({
        topic: topicName,
        count: 100,
      });

      const topics = [
        RenderStateBuilder.topic({ name: topicName, schemaName: "tf2_msgs/TFMessage" }),
      ];

      const mockBatchIterator = {
        async *[Symbol.asyncIterator]() {
          yield messages;
        },
      };

      const customRendererInstance = createMockRenderer({
        schemaSubscriptions: new Map([["tf2_msgs/TFMessage", [{ preload: true }]]]),
      });

      jest.mocked(Renderer).mockImplementationOnce(() => customRendererInstance as any);

      const mockContext = createPreloadingContext({
        initialState: {
          scene: {
            transforms: {
              enablePreloading: true,
            },
            enableStats: false, // Stats disabled
          },
          topics: {
            [topicName]: { visible: true },
          },
        },
        onSubscribe: (args: any) => {
          void args.onNewRangeIterator?.(mockBatchIterator);
        },
      });

      const props = setup({}, mockContext);

      // When
      const { container } = render(
        <MockMessagePipelineProvider>
          <ThreeDeeRender {...props} />
        </MockMessagePipelineProvider>,
      );

      await waitFor(() => {
        expect(customRendererInstance.setTopics).toBeDefined();
        expect(mockContext.onRender).toBeDefined();
      });

      act(() => {
        mockContext.onRender!(
          {
            topics,
            currentFrame: [],
            currentTime: { sec: 100, nsec: 0 },
          },
          jest.fn(),
        );
      });

      // Wait for preloading to complete
      await waitFor(
        () => {
          expect(customRendererInstance.handleAllFramesMessages).toHaveBeenCalled();
        },
        { timeout: 2000 },
      );

      // Then - Loading indicator should NOT appear (stats disabled)
      const loadingElement = container.querySelector('[class*="loadingTransforms"]');
      expect(loadingElement).not.toBeInTheDocument();
    });
  });

  describe("坐标变换预加载的内存管理", () => {
    it("范围订阅已覆盖的变换话题不再要求播放器缓存全量历史", async () => {
      const topicName = "/tf";
      const subscribe = jest.fn();
      const subscribeMessageRange = jest.fn(() => jest.fn());
      const customRendererInstance = createMockRenderer({
        schemaSubscriptions: new Map([["tf2_msgs/TFMessage", [{ preload: true }]]]),
      });
      mockedRenderer.mockImplementationOnce(() => customRendererInstance as unknown as Renderer);

      const mockContext = createMockContext({
        subscribe,
        subscribeMessageRange,
        initialState: {
          scene: { transforms: { enablePreloading: true } },
          topics: { [topicName]: { visible: true } },
        },
      });

      render(
        <MockMessagePipelineProvider>
          <ThreeDeeRender {...setup({}, mockContext)} />
        </MockMessagePipelineProvider>,
      );
      await waitFor(() => {
        expect(mockContext.onRender).toBeDefined();
      });

      act(() => {
        mockContext.onRender!(
          {
            topics: [
              RenderStateBuilder.topic({ name: topicName, schemaName: "tf2_msgs/TFMessage" }),
            ],
          },
          jest.fn(),
        );
      });

      await waitFor(() => {
        expect(subscribe).toHaveBeenCalled();
        expect(subscribeMessageRange).toHaveBeenCalled();
      });
      const calls = subscribe.mock.calls;
      const subscriptions = calls[calls.length - 1]?.[0] as Record<string, unknown>[];
      expect(subscriptions).toHaveLength(1);
      expect(subscriptions[0]).toEqual(
        expect.objectContaining({ topic: topicName, sampling: undefined }),
      );
      expect(subscriptions[0]).not.toHaveProperty("preload");
    });

    it("预加载仅保留转换结果，原消息保持不变", async () => {
      const topicName = "/tf";
      const convertedMessage = { transforms: [{ child_frame_id: "base_link" }] };
      const originalMessage = { transforms: [{ raw: true }] };
      const preloaded = MessageEventBuilder.messageEvent({
        topic: topicName,
        schemaName: "foxglove.FrameTransforms",
        message: convertedMessage,
        receiveTime: { sec: 100, nsec: 5 },
        originalMessageEvent: MessageEventBuilder.messageEvent({
          topic: topicName,
          schemaName: "tf2_msgs/TFMessage",
          message: originalMessage,
          receiveTime: { sec: 100, nsec: 5 },
        }),
      });

      const customRendererInstance = createMockRenderer({
        schemaSubscriptions: new Map([["tf2_msgs/TFMessage", [{ preload: true }]]]),
      });
      mockedRenderer.mockImplementationOnce(() => customRendererInstance as unknown as Renderer);

      const mockContext = createMockContext({
        initialState: {
          scene: { transforms: { enablePreloading: true } },
          topics: { [topicName]: { visible: true } },
        },
        subscribeMessageRange: jest.fn((args: SubscribeMessageRangeArgs) => {
          const batchIterator = {
            async *[Symbol.asyncIterator]() {
              yield [preloaded];
            },
          };
          void args.onNewRangeIterator(batchIterator);
          return jest.fn();
        }),
      });

      render(
        <MockMessagePipelineProvider>
          <ThreeDeeRender {...setup({}, mockContext)} />
        </MockMessagePipelineProvider>,
      );
      await waitFor(() => {
        expect(mockContext.onRender).toBeDefined();
      });

      act(() => {
        mockContext.onRender!(
          {
            topics: [
              RenderStateBuilder.topic({ name: topicName, schemaName: "tf2_msgs/TFMessage" }),
            ],
            currentFrame: [],
            currentTime: { sec: 100, nsec: 0 },
          },
          jest.fn(),
        );
      });

      await waitFor(
        () => {
          expect(
            customRendererInstance.handleAllFramesMessages.mock.calls.at(-1)?.[0],
          ).toHaveLength(1);
        },
        { timeout: 2000 },
      );
      const calls = customRendererInstance.handleAllFramesMessages.mock.calls;
      const lastFrames = calls[calls.length - 1]?.[0] as MessageEvent[];
      expect(lastFrames).toHaveLength(1);
      expect(lastFrames[0]?.message).toBe(convertedMessage);
      expect(lastFrames[0]?.originalMessageEvent).toBeUndefined();
      expect(lastFrames[0]).not.toBe(preloaded);
      expect(preloaded.originalMessageEvent?.message).toBe(originalMessage);
    });
  });

  describe("transform preload alert", () => {
    const TRANSFORM_ALERT_ID = "transform-preload";

    const lastAlertFor = (mockContext: BuiltinPanelExtensionContext, alertId: string): unknown => {
      const calls = (mockContext.unstable_setAlert as jest.Mock).mock.calls.filter(
        (call) => call[0] === alertId,
      );
      return calls.at(-1)?.[1];
    };

    it("surfaces an info alert when a transform topic exists and preloading is disabled", async () => {
      // Given
      const topics = [
        RenderStateBuilder.topic({ name: "/tf", schemaName: "tf2_msgs/TFMessage" }),
        RenderStateBuilder.topic({ name: "/other", schemaName: "std_msgs/String" }),
      ];
      const mockContext = createMockContext();
      const props = setup({}, mockContext);

      render(
        <MockMessagePipelineProvider>
          <ThreeDeeRender {...props} />
        </MockMessagePipelineProvider>,
      );
      await waitFor(() => {
        expect(mockContext.onRender).toBeDefined();
      });

      // When
      act(() => {
        mockContext.onRender!({ topics }, jest.fn());
      });

      // Then
      await waitFor(() => {
        expect(lastAlertFor(mockContext, TRANSFORM_ALERT_ID)).toEqual(
          expect.objectContaining({
            severity: "info",
            message: expect.any(String),
            tip: expect.any(String),
          }),
        );
      });
    });

    it("clears the alert when a transform topic exists but preloading is enabled", async () => {
      // Given
      const topics = [RenderStateBuilder.topic({ name: "/tf", schemaName: "tf2_msgs/TFMessage" })];
      const mockContext = createMockContext({
        initialState: {
          scene: {
            transforms: {
              enablePreloading: true,
            },
          },
        },
      });
      const props = setup({}, mockContext);

      render(
        <MockMessagePipelineProvider>
          <ThreeDeeRender {...props} />
        </MockMessagePipelineProvider>,
      );
      await waitFor(() => {
        expect(mockContext.onRender).toBeDefined();
      });
      (mockContext.unstable_setAlert as jest.Mock).mockClear();

      // When
      act(() => {
        mockContext.onRender!({ topics }, jest.fn());
      });

      // Then
      await waitFor(() => {
        expect(mockContext.unstable_setAlert).toHaveBeenCalledWith(TRANSFORM_ALERT_ID, undefined);
      });
      expect(lastAlertFor(mockContext, TRANSFORM_ALERT_ID)).toBeUndefined();
    });

    it("does not show the alert when no transform topic exists", async () => {
      // Given
      const topics = [RenderStateBuilder.topic({ name: "/other", schemaName: "std_msgs/String" })];
      const mockContext = createMockContext();
      const props = setup({}, mockContext);

      render(
        <MockMessagePipelineProvider>
          <ThreeDeeRender {...props} />
        </MockMessagePipelineProvider>,
      );
      await waitFor(() => {
        expect(mockContext.onRender).toBeDefined();
      });

      // When
      act(() => {
        mockContext.onRender!({ topics }, jest.fn());
      });

      // Then
      await waitFor(() => {
        expect(mockContext.unstable_setAlert).toHaveBeenCalledWith(TRANSFORM_ALERT_ID, undefined);
      });
      expect(lastAlertFor(mockContext, TRANSFORM_ALERT_ID)).toBeUndefined();
    });

    it("does not throw when the host does not provide unstable_setAlert", async () => {
      // Given
      const topics = [RenderStateBuilder.topic({ name: "/tf", schemaName: "tf2_msgs/TFMessage" })];
      const mockContext = createMockContext({ unstable_setAlert: undefined });
      const props = setup({}, mockContext);

      render(
        <MockMessagePipelineProvider>
          <ThreeDeeRender {...props} />
        </MockMessagePipelineProvider>,
      );
      await waitFor(() => {
        expect(mockContext.onRender).toBeDefined();
      });

      // When / Then
      expect(() => {
        act(() => {
          mockContext.onRender!({ topics }, jest.fn());
        });
      }).not.toThrow();
    });
  });

  describe("topic timestamp synchronization", () => {
    it("disables latest-per-render-tick only for topics actually participating in sync", async () => {
      const subscription = { handler: jest.fn() };
      const customRendererInstance = createMockRenderer({
        schemaSubscriptions: new Map([["test.Message", [subscription]]]),
      });
      jest.mocked(Renderer).mockImplementationOnce(() => customRendererInstance as any);
      const subscribe = jest.fn();
      const mockContext = createMockContext({
        subscribe,
        initialState: {
          topicsSynchronize: true,
          topics: {
            "/a": { visible: true, synchronize: true },
            "/b": { visible: true, synchronize: true },
            "/other": { visible: true },
          },
        },
      });
      render(
        <MockMessagePipelineProvider>
          <ThreeDeeRender {...setup({}, mockContext)} />
        </MockMessagePipelineProvider>,
      );
      await waitFor(() => {
        expect(mockContext.onRender).toBeDefined();
      });

      act(() => {
        mockContext.onRender!(
          {
            topics: [
              { name: "/a", schemaName: "test.Message" },
              { name: "/b", schemaName: "test.Message" },
              { name: "/other", schemaName: "test.Message" },
            ],
          },
          jest.fn(),
        );
      });

      await waitFor(() => {
        expect(subscribe).toHaveBeenLastCalledWith(
          expect.arrayContaining([
            expect.objectContaining({ topic: "/a", sampling: undefined }),
            expect.objectContaining({ topic: "/b", sampling: undefined }),
            expect.objectContaining({
              topic: "/other",
              sampling: { mode: "latest-per-render-tick" },
            }),
          ]),
        );
      });
    });

    it("keeps latest-per-render-tick when fewer than two topics request sync", async () => {
      const customRendererInstance = createMockRenderer({
        schemaSubscriptions: new Map([["test.Message", [{ handler: jest.fn() }]]]),
      });
      jest.mocked(Renderer).mockImplementationOnce(() => customRendererInstance as any);
      const subscribe = jest.fn();
      const mockContext = createMockContext({
        subscribe,
        initialState: {
          topicsSynchronize: true,
          topics: { "/a": { visible: true, synchronize: true } },
        },
      });
      render(
        <MockMessagePipelineProvider>
          <ThreeDeeRender {...setup({}, mockContext)} />
        </MockMessagePipelineProvider>,
      );
      await waitFor(() => {
        expect(mockContext.onRender).toBeDefined();
      });

      act(() => {
        mockContext.onRender!({ topics: [{ name: "/a", schemaName: "test.Message" }] }, jest.fn());
      });

      await waitFor(() => {
        expect(subscribe).toHaveBeenLastCalledWith([
          expect.objectContaining({
            topic: "/a",
            sampling: { mode: "latest-per-render-tick" },
          }),
        ]);
      });
    });
  });
});
