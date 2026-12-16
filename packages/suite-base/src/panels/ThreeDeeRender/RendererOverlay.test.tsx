/** @jest-environment jsdom */

// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import "@testing-library/jest-dom";

import { act, render, screen, waitFor } from "@testing-library/react";
import { Object3D } from "three";

import ThemeProvider from "@lichtblick/suite-base/theme/ThemeProvider";

import type { IRenderer } from "./IRenderer";
import type { SelectionObject } from "./Interactions";
import { RendererOverlay } from "./RendererOverlay";
import { makeSceneEntity } from "./builders/sceneEntity";
import { RenderablePrimitive } from "./renderables/primitives/RenderablePrimitive";

let mockLastHoverTooltipProps: any = undefined;
let mockHoverTooltipRenderCount = 0;

jest.mock("./Interactions/HoverTooltip", () => {
  return {
    __esModule: true,
    HoverTooltip: (props: any) => {
      mockLastHoverTooltipProps = props;
      mockHoverTooltipRenderCount++;
      return undefined;
    },
  };
});

jest.mock("./Interactions", () => {
  return {
    __esModule: true,
    InteractionContextMenu: () => <div data-testid="selection-menu" />,
    Interactions: ({ selectedObject }: { selectedObject?: SelectionObject }) =>
      selectedObject != undefined ? (
        <div data-testid="selection-details">
          {JSON.stringify(selectedObject.object.interactionData?.originalMessage)}
        </div>
      ) : undefined,
  };
});

jest.mock("@lichtblick/suite-base/hooks/usePanelMousePresence", () => {
  return {
    __esModule: true,
    usePanelMousePresence: () => true,
  };
});

jest.mock("react-use", () => {
  return {
    __esModule: true,
    useLongPress: () => ({}),
  };
});

jest.mock("@lichtblick/suite-base/panels/ThreeDeeRender/HUD", () => {
  return {
    __esModule: true,
    HUD: () => undefined,
  };
});

jest.mock("./Stats", () => {
  return {
    __esModule: true,
    Stats: () => undefined,
  };
});

const mockRendererEventCallbacks = new Map<string, (...args: any[]) => void>();
type MockRenderer = {
  fixedFrameId: string | undefined;
  setPickingEnabled: jest.Mock;
  setSelectedRenderable: jest.Mock;
  canResetView: jest.Mock;
  resetView: jest.Mock;
  getContextMenuItems: jest.Mock;
};
function createMockRenderer(fixedFrameId?: string): MockRenderer {
  return {
    setPickingEnabled: jest.fn(),
    setSelectedRenderable: jest.fn(),
    canResetView: jest.fn(() => false),
    resetView: jest.fn(),
    getContextMenuItems: jest.fn(() => []),
    fixedFrameId,
  };
}
const mockRenderer = createMockRenderer();
let mockCurrentRenderer: MockRenderer | undefined = mockRenderer;

jest.mock("./RendererContext", () => {
  return {
    __esModule: true,
    useRenderer: () => mockCurrentRenderer,
    useRendererEvent: (eventName: string, cb: (...args: any[]) => void) => {
      mockRendererEventCallbacks.set(eventName, cb);
    },
  };
});

describe("<RendererOverlay /> hover wiring", () => {
  beforeEach(() => {
    mockRendererEventCallbacks.clear();
    mockLastHoverTooltipProps = undefined;
    jest.clearAllMocks();
  });

  function renderOverlay(canvas: HTMLCanvasElement | ReactNull) {
    return render(
      <ThemeProvider isDark={false}>
        <RendererOverlay
          addPanel={jest.fn() as any}
          canPublish={false}
          canvas={canvas}
          enableStats={false}
          interfaceMode="3d"
          measureActive={false}
          onChangePublishClickType={jest.fn()}
          onClickMeasure={jest.fn()}
          onClickPublish={jest.fn()}
          onShowTopicSettings={jest.fn()}
          onTogglePerspective={jest.fn()}
          perspective={false}
          publishActive={false}
          publishClickType="point"
          timezone={undefined}
        />
      </ThemeProvider>,
    );
  }

  it("渲染器取消选中后，详情面板不再显示已回收的实体", () => {
    const selection = { renderable: { topic: "/map", details: () => ({ id: "a" }) } };
    renderOverlay(document.createElement("canvas"));
    act(() => {
      mockRendererEventCallbacks.get("renderablesClicked")?.([selection], { x: 1, y: 1 });
    });
    expect(mockRenderer.setSelectedRenderable).toHaveBeenCalledWith(selection);

    act(() => {
      mockRendererEventCallbacks.get("selectedRenderable")?.(selection);
    });
    expect(screen.getByTestId("selection-details")).toBeInTheDocument();
    act(() => {
      mockRendererEventCallbacks.get("selectedRenderable")?.(undefined);
    });
    expect(screen.queryByTestId("selection-details")).not.toBeInTheDocument();
  });

  it("同一实体收到新决策后更新详情，移除和复用发生在同一帧时保持未选中", () => {
    const renderable = new RenderablePrimitive("a", mockRenderer as unknown as IRenderer);
    const entity = (id: string, value: string) =>
      makeSceneEntity({ id, metadata: [{ key: "decision", value }] });
    renderable.userData.entity = entity("a", "yield");
    renderOverlay(document.createElement("canvas"));
    act(() => {
      mockRendererEventCallbacks.get("selectedRenderable")?.({ renderable });
    });
    expect(screen.getByTestId("selection-details")).toHaveTextContent("yield");

    act(() => {
      renderable.userData.entity = entity("a", "overtake");
      mockRendererEventCallbacks.get("endFrame")?.();
    });
    expect(screen.getByTestId("selection-details")).toHaveTextContent("overtake");
    expect(mockRenderer.setSelectedRenderable).not.toHaveBeenCalled();

    act(() => {
      mockRendererEventCallbacks.get("selectedRenderable")?.(undefined);
      renderable.userData.entity = entity("c", "yield");
      mockRendererEventCallbacks.get("endFrame")?.();
    });
    expect(screen.queryByTestId("selection-details")).not.toBeInTheDocument();
  });

  it("重叠目标中的候选被移除时关闭菜单，防止选中复用对象", () => {
    const parent = new Object3D();
    const a = new Object3D();
    const b = new Object3D();
    parent.add(a, b);
    renderOverlay(document.createElement("canvas"));
    act(() => {
      mockRendererEventCallbacks.get("renderablesClicked")?.(
        [{ renderable: a }, { renderable: b }],
        { x: 1, y: 1 },
      );
    });
    expect(screen.getByTestId("selection-menu")).toBeInTheDocument();
    act(() => {
      parent.remove(a);
    });
    expect(screen.queryByTestId("selection-menu")).not.toBeInTheDocument();
  });

  it("maps hovered selections into HoverTooltip entities and absolute client position", async () => {
    const canvas = document.createElement("canvas");
    canvas.getBoundingClientRect = jest.fn(() => ({
      left: 100,
      top: 200,
      right: 500,
      bottom: 600,
      width: 400,
      height: 400,
      x: 100,
      y: 200,
      toJSON: () => "",
    }));

    renderOverlay(canvas);

    const cb = mockRendererEventCallbacks.get("renderableHovered");
    expect(cb).toBeDefined();
    const hoverMovedCb = mockRendererEventCallbacks.get("hoverMoved");
    expect(hoverMovedCb).toBeDefined();

    const details = {
      metadata: [
        { key: "m1", value: "mv1" },
        { key: 123, value: true },
      ],
      id: 42,
      frame_id: "map",
      enabled: false,
      nested: { a: 1 },
    };

    const renderable = {
      topic: "/my_topic",
      name: "my_entity on /my_topic",
      userData: { entityId: "my_entity" },
      details: jest.fn(() => details),
      instanceDetails: jest.fn(),
    };

    act(() => {
      hoverMovedCb?.({ x: 10, y: 20 } as any);
      cb?.(
        [
          {
            renderable,
            instanceIndex: undefined,
          },
        ] as any,
        { x: 10, y: 20 } as any,
      );
    });

    await waitFor(() => {
      expect(mockLastHoverTooltipProps).toBeDefined();
      expect(mockLastHoverTooltipProps.position).toEqual({ clientX: 110, clientY: 220 });
      expect(mockLastHoverTooltipProps.entities).toHaveLength(1);
    });

    const entity = mockLastHoverTooltipProps.entities[0];
    expect(entity.topic).toBe("/my_topic");
    expect(entity.entityId).toBe("my_entity");

    // metadata[] is included and coerced to strings
    expect(entity.metadata).toEqual(
      expect.arrayContaining([
        { key: "m1", value: "mv1" },
        { key: "123", value: "true" },
      ]),
    );

    // primitive top-level fields are included
    expect(entity.metadata).toEqual(
      expect.arrayContaining([
        { key: "id", value: "42" },
        { key: "frame_id", value: "map" },
        { key: "enabled", value: "false" },
      ]),
    );

    // nested objects are excluded
    expect(entity.metadata).not.toEqual(
      expect.arrayContaining([{ key: "nested", value: "[object Object]" }]),
    );
  });

  it("uses instanceDetails when instanceIndex is provided", async () => {
    const canvas = document.createElement("canvas");
    canvas.getBoundingClientRect = jest.fn(() => ({
      left: 0,
      top: 0,
      right: 100,
      bottom: 100,
      width: 100,
      height: 100,
      x: 0,
      y: 0,
      toJSON: () => "",
    }));

    renderOverlay(canvas);

    const cb = mockRendererEventCallbacks.get("renderableHovered");
    expect(cb).toBeDefined();

    const renderable = {
      topic: "/t",
      name: "n",
      userData: { entityId: "n" },
      details: jest.fn(() => ({ metadata: [{ key: "wrong", value: "wrong" }] })),
      instanceDetails: jest.fn(() => ({ metadata: [{ key: "ok", value: "yes" }], id: 9 })),
    };

    act(() => {
      cb?.(
        [
          {
            renderable,
            instanceIndex: 3,
          },
        ] as any,
        { x: 1, y: 2 } as any,
      );
    });

    await waitFor(() => {
      expect(mockLastHoverTooltipProps.entities).toHaveLength(1);
    });

    expect(renderable.instanceDetails).toHaveBeenCalledWith(3);
    expect(renderable.details).not.toHaveBeenCalled();

    const entity = mockLastHoverTooltipProps.entities[0];
    expect(entity.metadata).toEqual(expect.arrayContaining([{ key: "ok", value: "yes" }]));
    expect(entity.metadata).toEqual(expect.arrayContaining([{ key: "id", value: "9" }]));
  });

  it.each(["鼠标直接离开画布", "目标回收"])("%s 时清空普通悬浮信息", (action) => {
    const canvas = document.createElement("canvas");
    const parent = new Object3D();
    const renderable = new RenderablePrimitive("a", mockRenderer as unknown as IRenderer);
    renderable.userData.entity = makeSceneEntity({ id: "a" });
    parent.add(renderable);
    renderOverlay(canvas);
    act(() => {
      mockRendererEventCallbacks.get("renderableHovered")?.([{ renderable }]);
    });
    expect(mockLastHoverTooltipProps.entities).toHaveLength(1);

    act(() => {
      if (action === "目标回收") {
        parent.remove(renderable);
        renderable.userData.entity = makeSceneEntity({ id: "c" });
      } else {
        canvas.dispatchEvent(new MouseEvent("mouseleave"));
      }
    });
    expect(mockLastHoverTooltipProps.entities).toEqual([]);
    expect(mockRenderer.setSelectedRenderable).not.toHaveBeenCalled();
  });

  it("clears hovered entities when selections are empty", async () => {
    const canvas = document.createElement("canvas");
    canvas.getBoundingClientRect = jest.fn(() => ({
      left: 0,
      top: 0,
      right: 100,
      bottom: 100,
      width: 100,
      height: 100,
      x: 0,
      y: 0,
      toJSON: () => "",
    }));

    renderOverlay(canvas);

    const cb = mockRendererEventCallbacks.get("renderableHovered");
    expect(cb).toBeDefined();

    act(() => {
      cb?.([] as any, { x: 0, y: 0 } as any);
    });

    await waitFor(() => {
      expect(mockLastHoverTooltipProps.entities).toEqual([]);
    });
  });

  it("does not create tooltip entries for selections with no topic and no metadata", async () => {
    const canvas = document.createElement("canvas");
    canvas.getBoundingClientRect = jest.fn(() => ({
      left: 0,
      top: 0,
      right: 100,
      bottom: 100,
      width: 100,
      height: 100,
      x: 0,
      y: 0,
      toJSON: () => "",
    }));

    renderOverlay(canvas);

    const cb = mockRendererEventCallbacks.get("renderableHovered");
    expect(cb).toBeDefined();

    const renderable = {
      topic: undefined,
      name: "af949d5a-8243-4e53-8b39-dfb05aac50ba",
      userData: {},
      details: jest.fn(() => undefined),
      instanceDetails: jest.fn(() => undefined),
    };

    act(() => {
      cb?.(
        [
          {
            renderable,
            instanceIndex: undefined,
          },
        ] as any,
        { x: 10, y: 20 } as any,
      );
    });

    await waitFor(() => {
      expect(mockLastHoverTooltipProps).toBeDefined();
      expect(mockLastHoverTooltipProps.entities).toEqual([]);
    });
  });

  it("shows reset center in 3D toolbar when view is modified and calls resetView on click", async () => {
    mockRenderer.canResetView.mockReturnValue(true);
    const canvas = document.createElement("canvas");
    renderOverlay(canvas);

    const button = await screen.findByTestId("reset-center-button");
    expect(button).toBeInTheDocument();

    act(() => {
      button.click();
    });

    expect(mockRenderer.resetView).toHaveBeenCalled();
  });

  it("hides reset center when canResetView is false", () => {
    mockRenderer.canResetView.mockReturnValue(false);
    const canvas = document.createElement("canvas");
    renderOverlay(canvas);

    expect(screen.queryByTestId("reset-center-button")).not.toBeInTheDocument();
  });

  it("updates reset center visibility on cameraMove", async () => {
    mockRenderer.canResetView.mockReturnValue(false);
    const canvas = document.createElement("canvas");
    renderOverlay(canvas);

    expect(screen.queryByTestId("reset-center-button")).not.toBeInTheDocument();

    mockRenderer.canResetView.mockReturnValue(true);
    const cameraMoveCb = mockRendererEventCallbacks.get("cameraMove");
    expect(cameraMoveCb).toBeDefined();

    act(() => {
      cameraMoveCb?.();
    });

    await waitFor(() => {
      expect(screen.getByTestId("reset-center-button")).toBeInTheDocument();
    });
  });
});

describe("<RendererOverlay /> per-frame re-renders", () => {
  const baseProps = {
    addPanel: jest.fn() as any,
    canPublish: true,
    canvas: ReactNull,
    enableStats: false,
    interfaceMode: "3d" as const,
    measureActive: false,
    onChangePublishClickType: jest.fn(),
    onClickMeasure: jest.fn(),
    onClickPublish: jest.fn(),
    onShowTopicSettings: jest.fn(),
    onTogglePerspective: jest.fn(),
    perspective: false,
    publishActive: false,
    publishClickType: "point" as const,
    timezone: undefined,
  };

  beforeEach(() => {
    mockRendererEventCallbacks.clear();
    mockHoverTooltipRenderCount = 0;
    mockRenderer.fixedFrameId = undefined;
    mockCurrentRenderer = mockRenderer;
  });

  it("should not re-render when the parent re-renders with unchanged props", () => {
    // Given
    const view = render(
      <ThemeProvider isDark={false}>
        <RendererOverlay {...baseProps} />
      </ThemeProvider>,
    );
    const rendersAfterMount = mockHoverTooltipRenderCount;

    // When
    for (let i = 0; i < 3; i++) {
      view.rerender(
        <ThemeProvider isDark={false}>
          <RendererOverlay {...baseProps} />
        </ThemeProvider>,
      );
    }

    // Then
    expect(mockHoverTooltipRenderCount).toBe(rendersAfterMount);
  });

  it("should show the publish control once a frame reports a fixed frame", () => {
    // Given
    const view = render(
      <ThemeProvider isDark={false}>
        <RendererOverlay {...baseProps} />
      </ThemeProvider>,
    );
    expect(view.queryByLabelText("Click to publish")).toBeNull();

    // When
    mockRenderer.fixedFrameId = "map";
    act(() => {
      mockRendererEventCallbacks.get("startFrame")?.(0n, mockRenderer);
    });

    // Then
    expect(view.getByLabelText("Click to publish")).toBeInTheDocument();
  });

  it.each([
    ["a renderer with a fixed frame", undefined, createMockRenderer("map"), true],
    ["a renderer without a fixed frame", "map", createMockRenderer(), false],
    ["no renderer", "map", undefined, false],
  ])("should update the publish control right away when the renderer is replaced by %s", (_, initialFixedFrame, replacement, expectShown) => {
    // Given
    mockRenderer.fixedFrameId = initialFixedFrame;
    const view = render(
      <ThemeProvider isDark={false}>
        <RendererOverlay {...baseProps} />
      </ThemeProvider>,
    );
    expect(view.queryByLabelText("Click to publish") != undefined).toBe(!expectShown);

    // When: no startFrame from the replacement yet
    mockCurrentRenderer = replacement;
    view.rerender(
      <ThemeProvider isDark={false}>
        <RendererOverlay {...baseProps} perspective />
      </ThemeProvider>,
    );

    // Then
    expect(view.queryByLabelText("Click to publish") != undefined).toBe(expectShown);
  });

  it("should keep following startFrame after the renderer is replaced", () => {
    // Given
    const view = render(
      <ThemeProvider isDark={false}>
        <RendererOverlay {...baseProps} />
      </ThemeProvider>,
    );
    const replacement = createMockRenderer();
    mockCurrentRenderer = replacement;
    view.rerender(
      <ThemeProvider isDark={false}>
        <RendererOverlay {...baseProps} perspective />
      </ThemeProvider>,
    );

    // When
    replacement.fixedFrameId = "map";
    act(() => {
      mockRendererEventCallbacks.get("startFrame")?.(0n, replacement);
    });

    // Then
    expect(view.getByLabelText("Click to publish")).toBeInTheDocument();
  });
});
