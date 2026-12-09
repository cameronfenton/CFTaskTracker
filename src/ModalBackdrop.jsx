import { useRef } from 'react';

// Full-screen backdrop that closes its modal when the user clicks/presses
// outside of it. Requires pointerdown AND click on the backdrop itself so a
// text-selection drag that ends outside the modal does not close it.
export default function ModalBackdrop({ onClose, children }) {
  const pressedOnBackdrop = useRef(false);

  return (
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
