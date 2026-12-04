"use client";

import { type ComponentProps, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

type Props = ComponentProps<"textarea"> & { maxLines?: number };

/** A one-line text box that grows with its text up to maxLines, then scrolls. */
export function GrowingTextarea({ maxLines = 3, ref, value, ...props }: Props) {
  const own = useRef<HTMLTextAreaElement | null>(null);
  const [tall, setTall] = useState(false);

  const fit = useCallback(() => {
    const element = own.current;
    if (!element) return;
    const style = getComputedStyle(element);
    const line = parseFloat(style.lineHeight) || 24;
    const padding = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom);
    const max = line * maxLines + padding;
    element.style.height = "auto";
    const height = Math.min(element.scrollHeight, max);
    element.style.height = `${height}px`;
    element.style.overflowY = element.scrollHeight > max + 1 ? "auto" : "hidden";
    setTall(height > line * 1.5 + padding);
  }, [maxLines]);

  useLayoutEffect(fit, [fit, value]);

  // Text rewraps when the panel changes width, so the height is measured again.
  useEffect(() => {
    const element = own.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    let width = element.clientWidth;
    const observer = new ResizeObserver(() => {
      if (element.clientWidth === width) return;
      width = element.clientWidth;
      fit();
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [fit]);

  const setRef = useCallback(
    (element: HTMLTextAreaElement | null) => {
      own.current = element;
      if (typeof ref === "function") ref(element);
      else if (ref) ref.current = element;
    },
    [ref],
  );

  return <textarea {...props} ref={setRef} rows={1} value={value} data-tall={tall || undefined} />;
}
