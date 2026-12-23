import type { MouseEvent } from "react";
import type { ResizeDirection } from "../lib/useWindowFrame";

interface HandleDef {
  dir: ResizeDirection;
  className: string;
}

const HANDLES: readonly HandleDef[] = [
  { dir: "North", className: "top-0 left-2 right-1 h-[3px] cursor-ns-resize" },
  { dir: "South", className: "bottom-0 left-2 right-2 h-[4px] cursor-ns-resize" },
  { dir: "West", className: "left-0 top-2 bottom-2 w-[4px] cursor-ew-resize" },
  { dir: "East", className: "right-0 top-1 bottom-2 w-[4px] cursor-ew-resize" },
  { dir: "NorthWest", className: "top-0 left-0 w-2 h-2 cursor-nwse-resize" },
  { dir: "NorthEast", className: "top-0 right-0 w-1 h-1 cursor-nesw-resize" },
  { dir: "SouthWest", className: "bottom-0 left-0 w-2 h-2 cursor-nesw-resize" },
  { dir: "SouthEast", className: "bottom-0 right-0 w-2 h-2 cursor-nwse-resize" },
];

export function WindowResizeHandles({
  isTauri,
  isMaximized,
  onResizeStart,
}: {
  isTauri: boolean;
  isMaximized: boolean;
  onResizeStart: (direction: ResizeDirection) => Promise<void>;
}) {
  if (!isTauri || isMaximized) return null;

  const handleMouseDown = (dir: ResizeDirection) => (e: MouseEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    void onResizeStart(dir);
  };

  return (
    <>
      {HANDLES.map((h) => (
        <div
          key={h.dir}
          aria-hidden="true"
          data-no-drag
          onMouseDown={handleMouseDown(h.dir)}
          className={`fixed z-[60] ${h.className}`}
        />
      ))}
    </>
  );
}
