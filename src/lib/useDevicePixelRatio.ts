import { useEffect, useState } from "react";

export const CANVAS_SANS_FONT =
  '"Geist Variable", "Geist", "Inter", "Microsoft YaHei UI", "PingFang SC", "Noto Sans CJK SC", sans-serif';

export function useDevicePixelRatio(): number {
  const [dpr, setDpr] = useState(() =>
    typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1
  );

  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    let mq: MediaQueryList | null = null;

    const update = () => {
      const next = window.devicePixelRatio || 1;
      setDpr(next);
      listenFor(next);
    };

    const listenFor = (ratio: number) => {
      if (mq) {
        mq.removeEventListener("change", update);
      }
      mq = window.matchMedia(`(resolution: ${ratio}dppx)`);
      mq.addEventListener("change", update);
    };

    listenFor(window.devicePixelRatio || 1);
    return () => {
      if (mq) {
        mq.removeEventListener("change", update);
      }
    };
  }, []);

  return dpr;
}
