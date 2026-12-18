'use client';

/**
 * Tiny motion helpers for the public homepage. Everything writes CSS custom
 * properties inside requestAnimationFrame (no React re-renders per frame), and
 * everything is a no-op for reduced motion or touch/coarse pointers.
 */

import React, { useEffect, useRef, useState } from 'react';

export function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

function finePointer(): boolean {
  return (
    typeof window !== 'undefined' && window.matchMedia('(hover: hover) and (pointer: fine)').matches
  );
}

export function useReducedMotion(): boolean {
  const [reduce, setReduce] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    setReduce(mq.matches);
    const on = () => setReduce(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return reduce;
}

/**
 * Pointer position over `ref` as CSS vars: --px/--py (-0.5…0.5), --mx/--my (%),
 * --rx/--ry (tilt degrees, scaled by `tilt`). Sets `data-active` while hovered.
 */
export function usePointerVars<T extends HTMLElement>(
  ref: React.RefObject<T | null>,
  { tilt = 0 }: { tilt?: number } = {},
) {
  useEffect(() => {
    const el = ref.current;
    if (!el || prefersReducedMotion() || !finePointer()) return;
    let raf = 0;
    const move = (e: PointerEvent) => {
      const r = el.getBoundingClientRect();
      const x = (e.clientX - r.left) / r.width;
      const y = (e.clientY - r.top) / r.height;
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        el.style.setProperty('--px', (x - 0.5).toFixed(3));
        el.style.setProperty('--py', (y - 0.5).toFixed(3));
        el.style.setProperty('--mx', `${(x * 100).toFixed(1)}%`);
        el.style.setProperty('--my', `${(y * 100).toFixed(1)}%`);
        if (tilt) {
          el.style.setProperty('--rx', `${((0.5 - y) * tilt).toFixed(2)}deg`);
          el.style.setProperty('--ry', `${((x - 0.5) * tilt).toFixed(2)}deg`);
        }
        el.setAttribute('data-active', '');
      });
    };
    const leave = () => {
      cancelAnimationFrame(raf);
      el.style.setProperty('--px', '0');
      el.style.setProperty('--py', '0');
      el.style.setProperty('--rx', '0deg');
      el.style.setProperty('--ry', '0deg');
      el.removeAttribute('data-active');
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerleave', leave);
    return () => {
      cancelAnimationFrame(raf);
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerleave', leave);
    };
  }, [ref, tilt]);
}

/** A card that tilts toward the pointer and carries a warm spotlight. */
export function Tilt({
  children,
  className = '',
  max = 6,
  as: Tag = 'div',
  style,
}: {
  children: React.ReactNode;
  className?: string;
  max?: number;
  as?: 'div' | 'li' | 'article';
  style?: React.CSSProperties;
}) {
  const ref = useRef<HTMLElement>(null);
  usePointerVars(ref, { tilt: max });
  return React.createElement(
    Tag,
    { ref, className: `mk-tilt mk-spot ${className}`, style },
    children,
  );
}

/**
 * Writes `--p` (0 → 1) on `ref` as it travels through the public scroll
 * container's viewport: 0 when its top enters at the bottom, 1 when its
 * bottom reaches `end` of the viewport height.
 */
export function useScrollProgress<T extends HTMLElement>(
  ref: React.RefObject<T | null>,
  { start = 0.85, end = 0.4 }: { start?: number; end?: number } = {},
) {
  useEffect(() => {
    const el = ref.current;
    const root = document.getElementById('mk-scroll');
    if (!el || !root) return;
    if (prefersReducedMotion()) {
      el.style.setProperty('--p', '1');
      return;
    }
    let raf = 0;
    const update = () => {
      raf = 0;
      const vh = root.clientHeight;
      const r = el.getBoundingClientRect();
      const from = vh * start;
      const to = vh * end - r.height;
      const p = Math.min(1, Math.max(0, (from - r.top) / (from - to)));
      el.style.setProperty('--p', p.toFixed(4));
    };
    const onScroll = () => {
      if (!raf) raf = requestAnimationFrame(update);
    };
    update();
    root.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll);
    return () => {
      cancelAnimationFrame(raf);
      root.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
    };
  }, [ref, start, end]);
}

/** Cycles 0…n-1 every `ms` while mounted (frozen at 0 for reduced motion). */
export function useTicker(n: number, ms: number, paused = false): number {
  const [i, setI] = useState(0);
  useEffect(() => {
    if (paused || prefersReducedMotion()) return;
    const t = setInterval(() => setI((x) => (x + 1) % n), ms);
    return () => clearInterval(t);
  }, [n, ms, paused]);
  return i;
}
