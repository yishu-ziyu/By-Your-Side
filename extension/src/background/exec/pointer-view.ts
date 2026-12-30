import { sendCommand, type CommandGuard } from "../debugger.js";

export interface PointerView { scale: number; left: number; top: number; width: number; height: number; pageX: number; pageY: number }

interface MouseEventParams {
  type: "mouseMoved" | "mousePressed" | "mouseReleased";
  x: number;
  y: number;
  button?: string;
  buttons?: number;
  clickCount?: number;
}

const READ_MS = 1500;

// WHY: 问浏览器，不问网页脚本：网页能改写自己的 visualViewport，把点击引到别的按钮上。
export async function readPointerView(tabId: number): Promise<PointerView> {
  const { cssVisualViewport: seen, cssLayoutViewport: page } = await sendCommand<{
    cssVisualViewport?: { offsetX: number; offsetY: number; clientWidth: number; clientHeight: number; scale: number };
    cssLayoutViewport?: { pageX: number; pageY: number };
  }>(tabId, "Page.getLayoutMetrics", {}, undefined, READ_MS);
  const view = { scale: seen?.scale ?? NaN, left: seen?.offsetX ?? NaN, top: seen?.offsetY ?? NaN, width: seen?.clientWidth ?? NaN, height: seen?.clientHeight ?? NaN, pageX: page?.pageX ?? NaN, pageY: page?.pageY ?? NaN };

  if (!Object.values(view).every(Number.isFinite)) throw new Error("读不到网页当前的视口位置，未点击；请重新查看页面。");

  return view;
}

export function outsideZoomedView({ scale, left, top, width, height }: PointerView, x: number, y: number): boolean {
  return scale !== 1 && (x < left || y < top || x >= left + width || y >= top + height);
}

function movedWhileZoomed(before: PointerView, now: PointerView): boolean {
  return (before.scale !== 1 || now.scale !== 1) && (Object.keys(before) as Array<keyof PointerView>).some(key => before[key] !== now[key]);
}

// WHY: 全扩展的鼠标事件都从这里发。x、y 和网页脚本的核对一样按整个视口算；浏览器收鼠标事件却按双指放大后看得到的画面算，差的是画面挪动的距离，和放大倍数无关（Chrome 158 实测）。checked 是最后一次核对目标时的画面：放大着的网页之后又动过，就不按。松开必须送到，读不到新画面时用它换算。
export async function dispatchMouse(tabId: number, event: MouseEventParams, guard?: CommandGuard, checked?: PointerView): Promise<void> {
  const params = { ...event };

  const convert = Object.assign(async () => {
    await guard?.();
    const view = await readPointerView(tabId).catch(error => {
      if (event.type === "mouseReleased" && checked) return checked;
      throw error;
    });

    if (event.type === "mousePressed" && checked && movedWhileZoomed(checked, view)) {
      throw new Error((event.clickCount ?? 1) > 1
        ? "连点途中网页被缩放或挪动，剩余的点击没有派发。"
        : "核对目标之后网页又被缩放或挪动，视口已变，未点击；请重新查看页面再试。");
    }
    params.x = event.x - view.left;
    params.y = event.y - view.top;
  }, { kind: guard?.kind, checkNow: () => guard?.checkNow?.(), noteEffect: () => guard?.noteEffect?.() });

  await sendCommand(tabId, "Input.dispatchMouseEvent", params as unknown as Record<string, unknown>, convert);
}
