import { useCallback, useEffect, useState } from "react";

export function usePaneSize(
  storageKey: string,
  defaultPx: number,
  minPx: number,
  maxPx: number,
): [number, (deltaPx: number) => void, () => void] {
  const [size, setSize] = useState<number>(() => {
    try {
      const saved = window.localStorage.getItem(storageKey);
      if (saved !== null) {
        const parsed = Number(saved);
        if (Number.isFinite(parsed)) {
          return Math.min(maxPx, Math.max(minPx, parsed));
        }
      }
    } catch {
      // ignore storage errors
    }
    return defaultPx;
  });

  useEffect(() => {
    try {
      window.localStorage.setItem(storageKey, String(Math.round(size)));
    } catch {
      // ignore storage errors
    }
  }, [storageKey, size]);

  const applyDelta = useCallback(
    (deltaPx: number) => {
      setSize((prev) => Math.min(maxPx, Math.max(minPx, prev + deltaPx)));
    },
    [minPx, maxPx],
  );

  const reset = useCallback(() => {
    setSize(defaultPx);
  }, [defaultPx]);

  return [size, applyDelta, reset];
}

interface SplitHandleProps {
  direction?: "horizontal" | "vertical";
  onDelta: (deltaPx: number) => void;
  onReset?: () => void;
  title?: string;
}

export function SplitHandle({
  direction = "horizontal",
  onDelta,
  onReset,
  title,
}: SplitHandleProps) {
  const [dragging, setDragging] = useState(false);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    setDragging(true);

    let lastPos = direction === "horizontal" ? e.clientX : e.clientY;

    // Full-screen overlay prevents iframes or canvases from swallowing pointermove
    const overlay = document.createElement("div");
    overlay.style.position = "fixed";
    overlay.style.inset = "0";
    overlay.style.zIndex = "9999";
    overlay.style.cursor =
      direction === "horizontal" ? "col-resize" : "row-resize";
    overlay.style.background = "transparent";
    document.body.appendChild(overlay);
    document.body.style.userSelect = "none";

    const onMove = (ev: PointerEvent) => {
      const nextPos = direction === "horizontal" ? ev.clientX : ev.clientY;
      const delta = nextPos - lastPos;
      if (delta !== 0) {
        lastPos = nextPos;
        onDelta(delta);
      }
    };

    const cleanup = () => {
      setDragging(false);
      document.body.style.userSelect = "";
      overlay.remove();
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", cleanup);
      window.removeEventListener("pointercancel", cleanup);
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", cleanup);
    window.addEventListener("pointercancel", cleanup);
  };

  const isHorizontal = direction === "horizontal";

  return (
    <div
      role="separator"
      aria-orientation={isHorizontal ? "vertical" : "horizontal"}
      title={title}
      onPointerDown={handlePointerDown}
      onDoubleClick={onReset}
      className={`group relative shrink-0 select-none touch-none ${
        isHorizontal
          ? "w-0 h-full cursor-col-resize z-10"
          : "h-0 w-full cursor-row-resize z-10"
      }`}
    >
      {/* Expanded invisible hit target + subtle accent line on hover/drag */}
      <div
        className={`absolute flex items-center justify-center ${
          isHorizontal
            ? "-left-[3px] top-0 bottom-0 w-[7px]"
            : "left-0 right-0 -top-[3px] h-[7px]"
        }`}
      >
        <div
          className={`transition-colors ${
            isHorizontal ? "w-[1.5px] h-full" : "h-[1.5px] w-full"
          } ${
            dragging
              ? "bg-[#2B4C7E]"
              : "bg-transparent group-hover:bg-[#2B4C7E]/65"
          }`}
        />
      </div>
    </div>
  );
}
