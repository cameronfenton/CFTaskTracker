import { useCallback, useEffect, useRef, useState } from 'react';
import ModalBackdrop from './ModalBackdrop';

const MIN_SCALE = 1;
const MAX_SCALE = 8;
const ZOOM_STEP = 1.25;
const DOUBLE_CLICK_SCALE = 2.5;

// Full-screen image viewer stacked over the task hub. It renders its own
// ModalBackdrop, so it joins the backdrop stack: Escape closes only this layer
// (the hub underneath stays open). Wheel/buttons/keyboard zoom, drag-to-pan
// while zoomed, prev/next between images, and a click on the dimmed area to
// close. `items` are `{ attachment, url }` pairs — the hub fetches the image
// bytes as a blob because the download endpoint needs the workspace header.
const AttachmentLightbox = ({ items, index, onIndexChange, onClose, onDownload, onDelete, canDelete, meta, error }) => {
  const current = items[index];
  const [scale, setScale] = useState(MIN_SCALE);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [panning, setPanning] = useState(false);
  const rootRef = useRef(null);
  const scaleRef = useRef(MIN_SCALE);
  const panRef = useRef(null);

  // Reset zoom/pan whenever the viewed image changes.
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-running when `index` changes is the entire point (fresh zoom/pan per image); the body never reads it
  useEffect(() => {
    setScale(MIN_SCALE);
    setOffset({ x: 0, y: 0 });
    setPanning(false);
  }, [index]);

  useEffect(() => { scaleRef.current = scale; }, [scale]);

  // Focus the dialog on open so the arrow/zoom shortcuts work right away.
  useEffect(() => { rootRef.current?.focus(); }, []);

  const zoomTo = useCallback((next) => {
    const clamped = Math.min(MAX_SCALE, Math.max(MIN_SCALE, next));
    setScale(clamped);
    if (clamped === MIN_SCALE) setOffset({ x: 0, y: 0 });
  }, []);

  // Wheel zoom needs a native listener: React registers wheel handlers as
  // passive, so preventDefault (stopping the page behind from scrolling)
  // would not take effect from JSX.
  useEffect(() => {
    const el = rootRef.current;
    if (!el) return undefined;
    const handleWheel = (event) => {
      event.preventDefault();
      zoomTo(scaleRef.current * (event.deltaY > 0 ? 1 / ZOOM_STEP : ZOOM_STEP));
    };
    el.addEventListener('wheel', handleWheel, { passive: false });
    return () => el.removeEventListener('wheel', handleWheel);
  }, [zoomTo]);

  // Keyboard: arrows navigate, +/−/0 zoom. Escape is deliberately left to
  // ModalBackdrop's document-level stack listener (topmost backdrop wins).
  useEffect(() => {
    const handleKey = (event) => {
      if (event.key === 'ArrowRight') onIndexChange((index + 1) % items.length);
      else if (event.key === 'ArrowLeft') onIndexChange((index - 1 + items.length) % items.length);
      else if (event.key === '+' || event.key === '=') zoomTo(scaleRef.current * ZOOM_STEP);
      else if (event.key === '-' || event.key === '_') zoomTo(scaleRef.current / ZOOM_STEP);
      else if (event.key === '0') zoomTo(MIN_SCALE);
      else return;
      event.preventDefault();
    };
    document.addEventListener('keydown', handleKey);
    return () => document.removeEventListener('keydown', handleKey);
  }, [index, items.length, onIndexChange, zoomTo]);

  if (!current) return null;

  const { attachment, url } = current;
  const multiple = items.length > 1;

  const handlePointerDown = (event) => {
    if (scale <= MIN_SCALE) return;
    panRef.current = { id: event.pointerId, x: event.clientX, y: event.clientY, baseX: offset.x, baseY: offset.y };
    setPanning(true);
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const handlePointerMove = (event) => {
    const pan = panRef.current;
    if (!pan || pan.id !== event.pointerId) return;
    setOffset({ x: pan.baseX + (event.clientX - pan.x), y: pan.baseY + (event.clientY - pan.y) });
  };

  const endPan = (event) => {
    if (panRef.current?.id === event.pointerId) {
      panRef.current = null;
      setPanning(false);
    }
  };

  return (
    <ModalBackdrop onClose={onClose}>
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: Escape and the arrow/zoom shortcuts are handled by document-level keydown listeners above, independent of focus position; the dialog also carries accessible controls (close/download/delete/zoom) */}
      <div
        ref={rootRef}
        className="attachment-lightbox"
        role="dialog"
        aria-modal="true"
        aria-label={`Image preview: ${attachment.originalFilename}`}
        tabIndex={-1}
        data-testid="attachment-lightbox"
        onClick={(event) => {
          if (event.target === event.currentTarget) onClose();
        }}
      >
        <div className="lightbox-topbar">
          <div className="lightbox-caption">
            <strong className="lightbox-name" data-testid="attachment-lightbox-name">{attachment.originalFilename}</strong>
            <span className="lightbox-meta">{meta}</span>
          </div>
          <div className="lightbox-actions">
            <button type="button" className="lightbox-button" data-testid="attachment-lightbox-download" onClick={() => onDownload(attachment)}>Download</button>
            {canDelete && (
              <button type="button" className="lightbox-button is-danger" data-testid="attachment-lightbox-delete" onClick={() => onDelete(attachment)}>Delete</button>
            )}
            <button type="button" className="lightbox-button" data-testid="attachment-lightbox-close" onClick={onClose}>Close</button>
          </div>
        </div>
        {error && <p className="lightbox-error" role="alert">{error}</p>}
        <div className="lightbox-stage">
          {multiple && (
            <button type="button" className="lightbox-nav is-prev" aria-label="Previous image" data-testid="attachment-lightbox-prev" onClick={() => onIndexChange((index - 1 + items.length) % items.length)}>‹</button>
          )}
          <img
            className={`lightbox-image${scale > MIN_SCALE ? ' is-zoomed' : ''}${panning ? ' is-panning' : ''}`}
            src={url}
            alt={attachment.originalFilename}
            draggable={false}
            data-testid="attachment-lightbox-image"
            style={{ transform: `translate(${offset.x}px, ${offset.y}px) scale(${scale})` }}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={endPan}
            onPointerCancel={endPan}
            onDoubleClick={() => zoomTo(scale > MIN_SCALE ? MIN_SCALE : DOUBLE_CLICK_SCALE)}
          />
          {multiple && (
            <button type="button" className="lightbox-nav is-next" aria-label="Next image" data-testid="attachment-lightbox-next" onClick={() => onIndexChange((index + 1) % items.length)}>›</button>
          )}
        </div>
        <div className="lightbox-zoombar">
          <button type="button" className="lightbox-zoom" aria-label="Zoom out" data-testid="attachment-lightbox-zoom-out" disabled={scale <= MIN_SCALE} onClick={() => zoomTo(scale / ZOOM_STEP)}>−</button>
          <span className="lightbox-zoom-level" data-testid="attachment-lightbox-zoom-level">{Math.round(scale * 100)}%</span>
          <button type="button" className="lightbox-zoom" aria-label="Zoom in" data-testid="attachment-lightbox-zoom-in" disabled={scale >= MAX_SCALE} onClick={() => zoomTo(scale * ZOOM_STEP)}>+</button>
          <button type="button" className="lightbox-zoom is-reset" data-testid="attachment-lightbox-zoom-reset" onClick={() => zoomTo(MIN_SCALE)}>Reset</button>
        </div>
      </div>
    </ModalBackdrop>
  );
};

export default AttachmentLightbox;