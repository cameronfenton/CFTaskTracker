import { useRef, useState } from 'react';
import TaskCard from './TaskCard';

const columns = [
  { title: 'Backlog', status: 'Backlog', marker: '01' },
  { title: 'Waiting for Development', status: 'Waiting for Development', marker: '02' },
  { title: 'In Progress', status: 'In Progress', marker: '03' },
  { title: 'On Hold', status: 'On Hold', marker: '04' },
  { title: 'Done Complete', status: 'Done Complete', marker: '05' },
  { title: 'Done Cancelled', status: 'Done Cancelled', marker: '06' },
];

const MOUSE_DRAG_THRESHOLD_PX = 4;
const TOUCH_LONG_PRESS_MS = 300;
const TOUCH_SCROLL_CANCEL_PX = 10;
// Everything that must stay clickable/tappable instead of starting a drag.
const INTERACTIVE_SELECTOR = 'button, a, select, input, textarea, label, [role="button"], [contenteditable="true"]';

export default function KanbanBoard({ tasks = [], onTaskUpdate, onTaskDelete, onTaskOpen, onViewProfile }) {
  const [dropTarget, setDropTarget] = useState('');
  const [landedTaskId, setLandedTaskId] = useState(null);
  const pointerDrag = useRef(null);

  // Floating clone that follows the pointer while dragging; the original card
  // stays in place as a dashed placeholder slot.
  const createGhost = (drag) => {
    const rect = drag.el.getBoundingClientRect();
    const ghost = drag.el.cloneNode(true);
    ghost.removeAttribute('data-testid');
    ghost.removeAttribute('data-task-id');
    ghost.querySelectorAll('[data-testid]').forEach((node) => { node.removeAttribute('data-testid'); });
    ghost.classList.add('drag-ghost');
    ghost.classList.remove('is-dragging');
    ghost.setAttribute('aria-hidden', 'true');
    ghost.style.width = `${rect.width}px`;
    ghost.style.left = `${rect.left}px`;
    ghost.style.top = `${rect.top}px`;
    document.body.appendChild(ghost);
    drag.ghost = ghost;
  };

  const activateDrag = (drag) => {
    if (drag.active || pointerDrag.current !== drag) return;
    drag.active = true;
    try {
      drag.el.setPointerCapture?.(drag.pointerId);
    } catch {
      // Synthetic pointers (e.g. test-injected events) cannot be captured; the
      // events are dispatched directly on the element anyway.
    }
    drag.el.classList.add('is-dragging');
    createGhost(drag);
    if (drag.pointerType === 'touch') {
      // Block page scrolling once the drag has genuinely started.
      drag.blockScroll = (event) => event.preventDefault();
      window.addEventListener('touchmove', drag.blockScroll, { passive: false });
    }
  };

  const clearDrag = (drag) => {
    if (!drag) return;
    clearTimeout(drag.timer);
    drag.el.classList.remove('is-dragging');
    if (drag.blockScroll) window.removeEventListener('touchmove', drag.blockScroll);
    if (drag.ghost) {
      drag.ghost.remove();
      drag.ghost = null;
    }
    if (pointerDrag.current === drag) pointerDrag.current = null;
  };

  const handlePointerDragStart = (event, task) => {
    if (pointerDrag.current) return;
    if (event.button !== undefined && event.button !== 0) return;
    if (event.target.closest?.(INTERACTIVE_SELECTOR)) return;
    const el = event.currentTarget;
    const drag = {
      pointerId: event.pointerId,
      task,
      el,
      startX: event.clientX,
      startY: event.clientY,
      pointerType: event.pointerType || 'mouse',
      active: false,
      timer: 0,
      blockScroll: null,
      ghost: null,
      lastX: event.clientX,
      tilt: 0,
    };
    pointerDrag.current = drag;
    if (drag.pointerType === 'touch') {
      // Long-press to drag; a quick swipe scrolls the column instead.
      drag.timer = setTimeout(() => activateDrag(drag), TOUCH_LONG_PRESS_MS);
    }
    // Mouse/pen: activation happens in the move handler once the threshold is passed.
  };

  const handlePointerDragMove = (event) => {
    const drag = pointerDrag.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;
    const distance = Math.hypot(dx, dy);
    if (!drag.active) {
      if (drag.pointerType === 'touch') {
        if (distance > TOUCH_SCROLL_CANCEL_PX) clearDrag(drag); // user is scrolling
        return;
      }
      if (distance < MOUSE_DRAG_THRESHOLD_PX) return;
      activateDrag(drag);
    }
    if (drag.ghost) {
      // Tilt in the direction of travel: horizontal pointer velocity, eased
      // toward its target each move so the card leans into the motion.
      const velocity = event.clientX - drag.lastX;
      drag.lastX = event.clientX;
      const targetTilt = Math.max(-8, Math.min(8, velocity * 1.2));
      drag.tilt += (targetTilt - drag.tilt) * 0.3;
      drag.ghost.style.transform = `translate3d(${dx}px, ${dy}px, 0) rotate(${drag.tilt.toFixed(2)}deg) scale(1.02)`;
    }
    const column = document.elementFromPoint(event.clientX, event.clientY)?.closest('[data-testid-column]');
    const status = column?.getAttribute('data-testid-column') || '';
    setDropTarget((current) => current === status ? current : status);
  };

  const handlePointerDragEnd = (event) => {
    const drag = pointerDrag.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const ghost = drag.ghost;
    drag.ghost = null; // clearDrag must not yank the ghost mid-animation
    let moved = false;
    if (drag.active) {
      const column = document.elementFromPoint(event.clientX, event.clientY)?.closest('[data-testid-column]');
      const status = column?.getAttribute('data-testid-column');
      if (status && status !== drag.task.status) {
        moved = true;
        onTaskUpdate?.({ ...drag.task, status });
      }
    }
    // A pointer interaction that never activated a drag (mouse/pen moved under
    // the 4px threshold, or a touch tap before the long-press timer fired) is a
    // click on the card body: open the task hub. Drags, long-presses, and
    // swipe-scrolls never reach here with drag.active false.
    const wasClick = !drag.active;
    clearDrag(drag);
    setDropTarget('');
    if (wasClick) onTaskOpen?.(drag.task);
    if (!ghost) return;
    if (moved) {
      // Fade the ghost out where it was dropped; the real card lands in the
      // new column with a short settle animation (landedTaskId).
      ghost.style.transition = 'opacity .16s ease, transform .16s ease';
      ghost.style.opacity = '0';
      ghost.style.transform += ' scale(.92)';
      window.setTimeout(() => ghost.remove(), 200);
      setLandedTaskId(drag.task.id);
      window.setTimeout(() => setLandedTaskId((current) => (current === drag.task.id ? null : current)), 700);
    } else {
      // Dropped on the same column (or nowhere): glide the ghost back home.
      ghost.style.transition = 'transform .18s ease, opacity .18s ease';
      ghost.style.transform = 'translate3d(0, 0, 0)';
      ghost.style.opacity = '0';
      window.setTimeout(() => ghost.remove(), 220);
    }
  };

  const handlePointerDragCancel = (event) => {
    const drag = pointerDrag.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    clearDrag(drag);
    setDropTarget('');
  };

  return (
    <section className="kanban-board" data-testid="kanban-board" aria-label="Kanban board">
      {columns.map((column) => {
        const columnTasks = tasks.filter((task) => task.status === column.status);
        return (
          <section
            key={column.status}
            className={`kanban-column column-${column.marker} ${dropTarget === column.status ? 'is-drop-target' : ''}`}
            data-testid="kanban-column"
            data-testid-column={column.status}
            aria-label={column.title}
          >
            <header className="column-header" data-testid="kanban-column-header">
              <div className="column-title"><span className="column-marker">{column.marker}</span><h2>{column.title}</h2></div>
              <span className="column-count">{columnTasks.length}</span>
            </header>
            <ul className="column-task-list">
              {columnTasks.length ? columnTasks.map((task, index) => (
                <TaskCard
                  key={task.id || `${task.title}-${index}`}
                  task={task}
                  onTaskUpdate={onTaskUpdate}
                  onTaskDelete={onTaskDelete}
                  onTaskOpen={onTaskOpen}
                  onViewProfile={onViewProfile}
                  justMoved={landedTaskId === task.id}
                  onPointerDragStart={(event) => handlePointerDragStart(event, task)}
                  onPointerDragMove={handlePointerDragMove}
                  onPointerDragEnd={handlePointerDragEnd}
                  onPointerDragCancel={handlePointerDragCancel}
                />
              )) : <li className="column-empty" data-testid="column-empty">Nothing here yet</li>}
            </ul>
          </section>
        );
      })}
    </section>
  );
}
