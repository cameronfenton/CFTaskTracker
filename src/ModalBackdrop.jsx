import { useEffect, useRef } from 'react';

// Full-screen backdrop that closes its modal when the user clicks outside of
// it or presses Escape. Requires pointerdown AND click on the backdrop itself
// so a text-selection drag that ends outside the modal does not close it.
// Escape is watched on the document because modals do not autofocus, so focus
// usually stays on the button that opened them (outside the backdrop).
export default function ModalBackdrop({ onClose, children }) {
  const pressedOnBackdrop = useRef(false);

  useEffect(() => {
    const handleKey = (event) => {
      if (event.key === 'Escape') onClose?.();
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