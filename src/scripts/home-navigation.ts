import { writingAnchor } from '@data/nav';
import { navigate } from 'astro:transitions/client';
import { playHomeReveal } from './terminal-reveal';

const WHEEL_PAUSE_MS = 160;
const SWIPE_DISTANCE = 40;
const EDGE_TOLERANCE = 2;
const scrollKeys = new Map([
  ['ArrowUp', -1], ['PageUp', -1],
  ['ArrowDown', 1], ['PageDown', 1],
]);
const nativeScrollKeys = new Set(['Home', 'End', ' ']);

let teardown: (() => void) | undefined;

function initHome() {
  const viewport = document.querySelector<HTMLElement>('[data-home-viewport]');
  if (!viewport || teardown) return;
  const main = viewport.querySelector<HTMLElement>('main')!;
  const sections = Array.from(main.querySelectorAll<HTMLElement>(':scope > section[id]'));
  if (!sections.length) return;

  const sectionIndices = new Map(sections.map((section, index) => [`#${section.id}`, index]));
  const legacyWriting = sectionIndices.get(writingAnchor);
  if (legacyWriting !== undefined) sectionIndices.set('#latest-writing', legacyWriting);
  const footer = viewport.querySelector<HTMLElement>('.site-footer');
  const headerLinks = Array.from(document.querySelectorAll<HTMLAnchorElement>('.terminal-header a[href]'));
  const events = new AbortController();
  const { signal } = events;
  let active = -1;
  let stopReveal: (() => void) | undefined;
  let touchStart: { x: number; y: number; up: boolean; down: boolean } | undefined;
  const scrollLocked = () => viewport.hasAttribute('data-home-scroll-locked');
  const unlockScroll = () => viewport.removeAttribute('data-home-scroll-locked');

  function focusHeading(section: HTMLElement) {
    const heading = document.getElementById(section.getAttribute('aria-labelledby') ?? '');
    if (!heading) return;
    heading.tabIndex = -1;
    heading.focus({ preventScroll: true });
  }

  function show(index: number) {
    if (index === active || !sections[index]) return;
    const focus = document.activeElement;
    const focusWillBeHidden = sections[active]?.contains(focus) || footer?.contains(focus);
    stopReveal?.();
    touchStart = undefined;
    active = index;
    const section = sections[active];
    viewport!.dataset.homeActive = section.id;
    sections.forEach((item, position) => { item.hidden = position !== active; });
    if (footer) footer.hidden = section.id !== 'contact';
    viewport!.scrollTop = 0;
    for (const link of headerLinks) {
      const current = link.hash === `#${section.id}`;
      if (current) link.setAttribute('aria-current', 'location');
      else link.removeAttribute('aria-current');
    }
    if (focusWillBeHidden) focusHeading(section);
    viewport!.setAttribute('data-home-scroll-locked', '');
    stopReveal = playHomeReveal(section, unlockScroll);
  }

  function syncHash() {
    show(sectionIndices.get(location.hash) ?? 0);
  }

  function go(index: number, historyMode: 'auto' | 'replace', moveFocus = false, sourceElement?: Element) {
    if (index === active || !sections[index]) return false;
    const url = new URL(location.href);
    url.hash = sections[index].id;
    show(index);
    // Native fragment navigation can create an entry without Astro's state.
    if (historyMode === 'replace' && window.history.state === null) {
      window.history.replaceState(null, '', url);
      if (moveFocus) focusHeading(sections[index]);
      return true;
    }
    void navigate(url.href, { history: historyMode, sourceElement }).then(() => {
      if (moveFocus && !signal.aborted && index === active) focusHeading(sections[index]);
    });
    return true;
  }

  function canScroll(direction: number) {
    const { scrollTop, scrollHeight, clientHeight } = viewport!;
    return direction < 0 ? scrollTop > EDGE_TOLERANCE : scrollHeight - clientHeight - scrollTop > EDGE_TOLERANCE;
  }

  const overlayOpen = () => document.querySelector('dialog[open], .mobile-menu[open]') !== null;

  document.addEventListener('click', event => {
    if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    const target = event.composedPath()[0];
    const link = target instanceof Element ? target.closest<HTMLAnchorElement>('a[href]') : null;
    if (!link || (link.target && link.target !== '_self') || link.hasAttribute('download')) return;
    const url = new URL(link.href);
    if (url.origin !== location.origin || url.pathname !== location.pathname) return;
    if (url.hash === '#main') {
      event.preventDefault();
      main.focus({ preventScroll: true });
      return;
    }
    const index = sectionIndices.get(url.hash);
    if (index === undefined) return;
    event.preventDefault();
    // Let the mobile menu and command palette close and restore focus first.
    queueMicrotask(() => {
      if (signal.aborted) return;
      if (!go(index, 'auto', true, link)) focusHeading(sections[index]);
    });
  }, { capture: true, signal });

  let lastWheelTime = -Infinity;
  let discardWheelGesture = false;
  viewport.addEventListener('wheel', event => {
    if (overlayOpen() || event.ctrlKey || event.shiftKey || Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
    const now = performance.now();
    const newGesture = now - lastWheelTime >= WHEEL_PAUSE_MS;
    lastWheelTime = now;
    if (scrollLocked()) {
      discardWheelGesture = true;
    } else if (newGesture) {
      const direction = Math.sign(event.deltaY);
      discardWheelGesture = !canScroll(direction) && go(active + direction, 'replace');
    }
    if (discardWheelGesture) event.preventDefault();
  }, { passive: false, signal });

  viewport.addEventListener('touchstart', event => {
    const touch = event.touches[0];
    touchStart = event.touches.length === 1 && !scrollLocked() && !overlayOpen()
      ? { x: touch.clientX, y: touch.clientY, up: !canScroll(-1), down: !canScroll(1) }
      : undefined;
  }, { passive: true, signal });
  viewport.addEventListener('touchcancel', () => { touchStart = undefined; }, { passive: true, signal });
  viewport.addEventListener('touchend', event => {
    const start = touchStart;
    touchStart = undefined;
    if (!start || scrollLocked() || overlayOpen()) return;
    const touch = event.changedTouches[0];
    const distance = start.y - touch.clientY;
    if (Math.abs(distance) < SWIPE_DISTANCE || Math.abs(distance) <= Math.abs(start.x - touch.clientX)) return;
    const direction = Math.sign(distance);
    if (direction < 0 ? start.up : start.down) go(active + direction, 'replace');
  }, { passive: true, signal });

  const blockedScrollKeys = new Set<string>();
  document.addEventListener('keydown', event => {
    const direction = scrollKeys.get(event.key);
    if (!direction && !nativeScrollKeys.has(event.key)) return;
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || (event.shiftKey && event.key !== ' ') || overlayOpen()) return;
    const target = event.target instanceof Element ? event.target : null;
    if (target?.closest('input, textarea, select, summary, [contenteditable], [role="slider"]')) return;
    if (event.key === ' ' && target?.closest('button, [role="button"]')) return;
    const key = event.code || event.key;
    if (scrollLocked() || (event.repeat && blockedScrollKeys.has(key))) {
      blockedScrollKeys.add(key);
      event.preventDefault();
      return;
    }
    if (!direction) return;
    event.preventDefault();
    if (canScroll(direction)) {
      const distance = event.key.startsWith('Page') ? viewport.clientHeight * 0.9 : 40;
      viewport.scrollTop += distance * direction;
    } else if (!event.repeat) {
      go(active + direction, 'replace', true);
    }
  }, { signal });
  document.addEventListener('keyup', event => blockedScrollKeys.delete(event.code || event.key), { signal });
  window.addEventListener('blur', () => blockedScrollKeys.clear(), { signal });

  window.addEventListener('popstate', syncHash, { signal });
  window.addEventListener('hashchange', syncHash, { signal });
  syncHash();
  window.scrollTo({ top: 0, behavior: 'instant' });
  teardown = () => {
    events.abort();
    stopReveal?.();
    teardown = undefined;
  };
}

initHome();
document.addEventListener('astro:after-swap', initHome);
document.addEventListener('astro:page-load', initHome);
document.addEventListener('astro:before-swap', () => teardown?.());
