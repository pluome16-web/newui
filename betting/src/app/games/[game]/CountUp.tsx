'use client';

import { useEffect, useRef, useState } from 'react';

/**
 * Animate a number from 0 -> target over `ms` using requestAnimationFrame,
 * then settle on the exact target value. SSR-safe (guards window/raf) and
 * cleans up its frame on unmount or when the target changes.
 */
export function useCountUp(target: number, ms = 600): number {
  const [value, setValue] = useState(target);
  const rafRef = useRef<number | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof requestAnimationFrame === 'undefined') {
      setValue(target);
      return;
    }
    if (!Number.isFinite(target)) {
      setValue(target);
      return;
    }

    const from = 0;
    const start = performance.now();

    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / ms);
      // easeOutCubic for a snappy-then-settle feel
      const eased = 1 - Math.pow(1 - t, 3);
      setValue(from + (target - from) * eased);
      if (t < 1) {
        rafRef.current = requestAnimationFrame(tick);
      } else {
        setValue(target); // settle exactly
      }
    };

    rafRef.current = requestAnimationFrame(tick);
    return () => {
      if (rafRef.current != null) cancelAnimationFrame(rafRef.current);
    };
  }, [target, ms]);

  return value;
}

/**
 * Renders a count-up number. `format` maps the live numeric value to a string.
 */
export function CountUp({
  target,
  ms = 600,
  format,
  className,
}: {
  target: number;
  ms?: number;
  format: (n: number) => string;
  className?: string;
}) {
  const value = useCountUp(target, ms);
  return <span className={className}>{format(value)}</span>;
}
