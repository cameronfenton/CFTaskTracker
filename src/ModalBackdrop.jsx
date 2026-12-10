import { useEffect, useRef } from 'react';

// Full-screen backdrop that closes its modal when the user clicks outside of
// it or presses Escape. Requires pointerdown AND click on the backdrop itself
// so a text-selection drag that ends outside the modal does not close it.
// Escape is watched on the document so dismissal works no matter where focus
// sits inside the modal.
//
// Modals can stack (the profile viewer opens over the task hub or the People
// dialog), and every instance listens on the document, so the stack decides
// which one Escape belongs to: only the most recently mounted backdrop reacts.
// Outside-click already has that property for free — an inner backdrop's own
// area is never the outer backdrop's `currentTarget`.
//
// The same stack rule drives the focus behaviour (a11y pass): on mount the
// backdrop moves focus inside itself (unless a child effect already did — the
// task hub's quick-comment mode focuses the textarea), Tab cycles within the
// topmost backdrop only, and unmount restores focus to whatever was focused
// before the modal opened.
const openBackdrops = [];

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[contenteditable]:not([contenteditable="false"])',
  '[tabindex]',
].join(', ');

// Focusable, visible descendants of a backdrop, in DOM order. `tabIndex`
// already excludes tabindex="-1" nodes and disabled controls.
function getFocusable(root) {
  return [...root.querySelectorAll(FOCUSABLE_SELECTOR)].filter(
    (element) => element.tabIndex >= 0 && element.getClientRects().length > 0,
  );
}

export default function ModalBackdrop({ onClose, children }) {
  const pressedOnBackdrop = useRef(false);
  const stackToken = useRef(null);
  const rootRef = useRef(null);

  useEffect(() => {
    const token = {};
    stackToken.current = token;
    openBackdrops.push(token);
    return () => {
      const index = openBackdrops.indexOf(token);
      if (index >= 0) openBackdrops.splice(index, 1);
      if (stackToken.current === token) stackToken.current = null;
    };
  }, []);

  useEffect(() => {
    const handleKey = (event) => {
      if (event.key !== 'Escape') return;
      const top = openBackdrops[openBackdrops.length - 1];
      if (stackToken.current && top !== stackToken.current) return;
      onClose?.();
    };
    document.addEventListener('keydown', handleKey);
    return () => document.removeEventListener('keydown', handleKey);
  }, [onClose]);

  // Focus management: enter the modal on mount, trap Tab while it is the top
  // backdrop, restore the pre-modal focus on unmount. Child effects run before
  // this one, so a modal that already moved focus inside (quick-comment
  // textarea, lightbox controls) keeps that focus instead of being overridden.
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return undefined;
    const previouslyFocused = document.activeElement;
    if (!root.contains(previouslyFocused)) {
      const focusables = getFocusable(root);
      if (focusables.length > 0) focusables[0].focus();
      else {
        root.setAttribute('tabindex', '-1');
        root.focus();
      }
    }

    const handleTab = (event) => {
      if (event.key !== 'Tab') return;
      const top = openBackdrops[openBackdrops.length - 1];
      if (stackToken.current && top !== stackToken.current) return;
      const focusables = getFocusable(root);
      if (focusables.length === 0) {
        event.preventDefault();
        return;
      }
      const active = document.activeElement;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (!root.contains(active)) {
        event.preventDefault();
        first.focus();
        return;
      }
      // Wrap at the edges; also wrap when focus sits on a non-focusable node
      // outside the first/last element (document-order comparisons).
      const beforeFirst = Boolean(active.compareDocumentPosition(first) & Node.DOCUMENT_POSITION_FOLLOWING);
      const afterLast = Boolean(active.compareDocumentPosition(last) & Node.DOCUMENT_POSITION_PRECEDING);
      if (event.shiftKey && (active === first || beforeFirst)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (active === last || afterLast)) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', handleTab);

    return () => {
      document.removeEventListener('keydown', handleTab);
      if (previouslyFocused instanceof HTMLElement && previouslyFocused.isConnected) previouslyFocused.focus();
    };
  }, []);

  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: Escape dismissal is handled by a document-level keydown listener above, which works regardless of focus position
    <div
      ref={rootRef}
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      onPointerDown={(event) => {
        pressedOnBackdrop.current = event.target === event.currentTarget;
      }}
      onClick={(event) => {
        const outside = event.target === event.currentTarget && pressedOnBackdrop.current;
        pressedOnBackdrop.current = false;
        if (outside) onClose?.();
      }}
    >
      {children}
    </div>
  );
}