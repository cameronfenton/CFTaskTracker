import { useEffect, useRef } from 'react';

// Full-screen backdrop that closes its modal when the user clicks outside of
// it or presses Escape. Requires pointerdown AND click on the backdrop itself
// so a text-selection drag that ends outside the modal does not close it.
// Escape is watched on the document because modals do not autofocus, so focus
// usually stays on the button that opened them (outside the backdrop).
//
// Modals can stack (the profile viewer opens over the task hub or the People
// dialog), and every instance listens on the document, so the stack decides
// which one Escape belongs to: only the most recently mounted backdrop reacts.
// Outside-click already has that property for free — an inner backdrop's own
// area is never the outer backdrop's `currentTarget`.
const openBackdrops = [];

export default function ModalBackdrop({ onClose, children }) {
  const pressedOnBackdrop = useRef(false);
  const stackToken = useRef(null);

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

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: click-outside dismissal on a backdrop is a standard modal pattern; the dialog inside provides its own accessible controls (close button)
    // biome-ignore lint/a11y/useKeyWithClickEvents: Escape dismissal is handled by a document-level keydown listener above, which works regardless of focus position
    <div
      className="modal-backdrop"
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