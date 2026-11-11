import {useCallback, useEffect, useLayoutEffect, useRef, useState} from 'react';
import type {RefObject} from 'react';

export const HISTORY_COLLAPSE_MS = 320; // matches .history-drawer in style.css
const NAVIGATION_KEYS = new Set(['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' ']);

/** Scroll offset that puts `el` at the start (or end) of `container`, with a small margin. */
export function scrollTarget(containerTop: number, containerHeight: number, scrollTop: number, elTop: number, elHeight: number, align: 'start' | 'end', margin = 12) {
  const offset = elTop - containerTop + scrollTop;
  return align === 'start' ? Math.max(0, offset - margin) : Math.max(0, offset + elHeight - containerHeight + margin);
}

type Options = {
  scroller: RefObject<HTMLDivElement | null>;
  pending: string | null; turnCount: number; conversationKey: string;
  reducedMotion: boolean;
};

/**
 * Keeps the report thread readable while answers arrive:
 * - the waiting card is brought into view on submit;
 * - a new answer is revealed at its start, unless the reader scrolled away while waiting,
 *   in which case a "New response" control is offered instead of moving them;
 * - switching conversations opens at the latest answer.
 */
export function useThreadScroll({scroller, pending, turnCount, conversationKey, reducedMotion}: Options) {
  const pendingEl = useRef<HTMLElement | null>(null);
  const turnEls = useRef<(HTMLElement | null)[]>([]);
  const awayWhileWaiting = useRef(false);
  const previous = useRef({pending: null as string | null, turnCount, conversationKey});
  const [fresh, setFresh] = useState<number | null>(null);
  const [unseen, setUnseen] = useState<number | null>(null);
  const [announcement, setAnnouncement] = useState('');
  // A reveal requested while the report is hidden (narrow screens) waits until it is shown.
  const deferred = useRef<{kind: 'reveal'; index: number} | {kind: 'latest'; index: number} | null>(null);
  const hidden = () => !scroller.current || scroller.current.clientHeight === 0;

  const scrollTo = useCallback((el: HTMLElement | null, align: 'start' | 'end', animate = true) => {
    const box = scroller.current;
    if (!box || !el) return;
    const b = box.getBoundingClientRect(), r = el.getBoundingClientRect();
    if (align === 'end' && r.bottom <= b.bottom && r.top >= b.top) return; // already fully visible
    box.scrollTo({top: scrollTarget(b.top, box.clientHeight, box.scrollTop, r.top, r.height, align), behavior: animate && !reducedMotion ? 'smooth' : 'auto'});
  }, [scroller, reducedMotion]);

  const reveal = useCallback((index: number) => {
    scrollTo(turnEls.current[index], 'start');
    setUnseen(null);
    setFresh(index);
  }, [scrollTo]);

  // Any deliberate scrolling while a request runs means "leave me where I am".
  useEffect(() => {
    const box = scroller.current;
    if (!box || !pending) return;
    const away = () => { awayWhileWaiting.current = true; };
    const onKey = (e: KeyboardEvent) => { if (NAVIGATION_KEYS.has(e.key) && e.target === box) away(); };
    const onPointer = (e: PointerEvent) => { if (e.target === box) away(); }; // dragging the scrollbar
    box.addEventListener('wheel', away, {passive: true});
    box.addEventListener('touchmove', away, {passive: true});
    box.addEventListener('keydown', onKey);
    box.addEventListener('pointerdown', onPointer);
    return () => {
      box.removeEventListener('wheel', away);
      box.removeEventListener('touchmove', away);
      box.removeEventListener('keydown', onKey);
      box.removeEventListener('pointerdown', onPointer);
    };
  }, [scroller, pending]);

  useLayoutEffect(() => {
    const before = previous.current;
    previous.current = {pending, turnCount, conversationKey};
    if (pending && !before.pending) {
      awayWhileWaiting.current = false;
      setUnseen(null);
      requestAnimationFrame(() => scrollTo(pendingEl.current, 'end'));
      return;
    }
    const arrived = !pending && before.pending && turnCount === before.turnCount + 1;
    if (arrived) {
      const index = turnCount - 1;
      setAnnouncement(index === 0 ? 'Report ready.' : `Refinement ${index} ready.`);
      if (awayWhileWaiting.current) setUnseen(index);
      else if (hidden()) deferred.current = {kind: 'reveal', index};
      else requestAnimationFrame(() => reveal(index));
      return;
    }
    if (conversationKey !== before.conversationKey) {
      setUnseen(null); setFresh(null); deferred.current = null;
      if (turnCount > 0 && hidden()) deferred.current = {kind: 'latest', index: turnCount - 1};
      else if (turnCount > 0) {
        // The history list collapses as a conversation opens; settle again once that layout shift is over.
        const settle = () => scrollTo(turnEls.current[turnCount - 1], 'start', false);
        requestAnimationFrame(settle);
        const timer = window.setTimeout(settle, reducedMotion ? 0 : HISTORY_COLLAPSE_MS + 40);
        return () => clearTimeout(timer);
      }
    }
  }, [pending, turnCount, conversationKey, scrollTo, reveal, reducedMotion]);

  // Run a deferred reveal as soon as the report has a size again.
  useEffect(() => {
    const box = scroller.current;
    if (!box || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      const next = deferred.current;
      if (!next || box.clientHeight === 0) return;
      deferred.current = null;
      requestAnimationFrame(() => {
        if (next.kind === 'reveal') reveal(next.index);
        else scrollTo(turnEls.current[next.index], 'start', false);
      });
    });
    observer.observe(box);
    return () => observer.disconnect();
  }, [scroller, reveal, scrollTo]);

  // The highlight is a one-off cue, not a state.
  useEffect(() => {
    if (fresh === null) return;
    const timer = window.setTimeout(() => setFresh(null), 2400);
    return () => clearTimeout(timer);
  }, [fresh]);

  // If the reader scrolls the unseen answer into view themselves, the prompt has done its job.
  useEffect(() => {
    if (unseen === null) return;
    const el = turnEls.current[unseen], box = scroller.current;
    if (!el || !box || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(([entry]) => { if (entry.isIntersecting) setUnseen(null); }, {root: box, threshold: 0.15});
    observer.observe(el);
    return () => observer.disconnect();
  }, [unseen, scroller]);

  return {
    pendingRef: (el: HTMLElement | null) => { pendingEl.current = el; },
    turnRef: (index: number) => (el: HTMLElement | null) => { turnEls.current[index] = el; },
    fresh, unseen, announcement,
    jumpToUnseen: () => { if (unseen !== null) reveal(unseen); },
  };
}
