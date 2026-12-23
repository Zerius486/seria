import { useCallback, useEffect, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { getShowcaseScene } from "./demoShowcase";
import { isTauriRuntime } from "./ipc";

export type ResizeDirection =
  | "East"
  | "North"
  | "NorthEast"
  | "NorthWest"
  | "South"
  | "SouthEast"
  | "SouthWest"
  | "West";

export interface WindowFrameState {
  isTauri: boolean;
  showWindowControls: boolean;
  isMaximized: boolean;
  minimize: () => Promise<void>;
  toggleMaximize: () => Promise<void>;
  close: () => Promise<void>;
  startDragging: () => Promise<void>;
  startResizeDragging: (direction: ResizeDirection) => Promise<void>;
}

export function useWindowFrame(): WindowFrameState {
  const isTauri = isTauriRuntime();
  const showWindowControls = isTauri || getShowcaseScene() !== null;
  const [isMaximized, setIsMaximized] = useState(false);

  useEffect(() => {
    if (!isTauri) return;
    let active = true;
    const win = getCurrentWindow();

    const syncMaxState = () => {
      void win
        .isMaximized()
        .then((val) => {
          if (active) setIsMaximized(val);
        })
        .catch(() => {});
    };

    syncMaxState();

    let unlisten: (() => void) | null = null;
    void win
      .onResized(() => {
        syncMaxState();
      })
      .then((fn) => {
        if (active) unlisten = fn;
        else fn();
      })
      .catch(() => {});

    return () => {
      active = false;
      if (unlisten) unlisten();
    };
  }, [isTauri]);

  const minimize = useCallback(async () => {
    if (!isTauri) return;
    await getCurrentWindow().minimize().catch(() => {});
  }, [isTauri]);

  const toggleMaximize = useCallback(async () => {
    if (!isTauri) return;
    const win = getCurrentWindow();
    await win.toggleMaximize().catch(() => {});
    await win
      .isMaximized()
      .then((val) => setIsMaximized(val))
      .catch(() => {});
  }, [isTauri]);

  const close = useCallback(async () => {
    if (!isTauri) return;
    await getCurrentWindow().close().catch(() => {});
  }, [isTauri]);

  const startDragging = useCallback(async () => {
    if (!isTauri) return;
    await getCurrentWindow().startDragging().catch(() => {});
  }, [isTauri]);

  const startResizeDragging = useCallback(
    async (direction: ResizeDirection) => {
      if (!isTauri) return;
      await getCurrentWindow().startResizeDragging(direction).catch(() => {});
    },
    [isTauri]
  );

  return {
    isTauri,
    showWindowControls,
    isMaximized,
    minimize,
    toggleMaximize,
    close,
    startDragging,
    startResizeDragging,
  };
}
