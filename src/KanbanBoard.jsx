import { useEffect, useRef, useState } from 'react';
import TaskCard from './TaskCard';

// WIP limits are whole numbers in this range; blank clears the column's limit.
const WIP_LIMIT_MIN = 1;
const WIP_LIMIT_MAX = 99;

// The board is a single row of six columns above this width; below it the CSS
// media queries re-flow the grid, so the collapse feature only narrows grid
// tracks on the wide layout (narrow screens just get short collapsed cards).
const WIDE_BOARD_MEDIA = '(min-width: 1101px)';
const COLLAPSED_TRACK_PX = 60;
const EXPANDED_TRACK_MIN_PX = 220;
const BOARD_GAP_PX = 14;

function collapsedStorageKey(workspaceId) {
  return `cftracker:collapsed-columns:${workspaceId ?? 'default'}`;
}

function loadCollapsedColumns(workspaceId) {
  try {
    const parsed = JSON.parse(window.localStorage.getItem(collapsedStorageKey(workspaceId)) || '[]');
    return new Set(Array.isArray(parsed) ? parsed.filter((item) => typeof item === 'string') : []);
  } catch {
    return new Set();
  }
}

function useWideBoard() {
  const [wide, setWide] = useState(() => window.matchMedia?.(WIDE_BOARD_MEDIA).matches ?? true);
  useEffect(() => {
    const query = window.matchMedia?.(WIDE_BOARD_MEDIA);
    if (!query) return undefined;
    const onChange = (event) => setWide(event.matches);
    query.addEventListener('change', onChange);
    return () => query.removeEventListener('change', onChange);
  }, []);
  return wide;
}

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

export default function KanbanBoard({ tasks = [], onTaskUpdate, onTaskReorder, onTaskDelete, onTaskOpen, onViewProfile, manualOrder = false, wipLimits = {}, onWipLimitChange, workspaceId = null }) {
  const [dropTarget, setDropTarget] = useState('');
  const [landedTaskId, setLandedTaskId] = useState(null);
  // Where the dragged card would land: { status, insertIndex, beforeId }.
  // insertIndex counts the column's NON-dragged cards (the dragged card stays
  // mounted as the dashed placeholder); beforeId is the DOM id of the card the
  // drop lands directly above (null = end of column).
  const [dropHint, setDropHint] = useState(null);
  const [dragInfo, setDragInfo] = useState(null);
  const pointerDrag = useRef(null);
  // Inline WIP-limit editor: the status whose limit chip is being edited, plus
  // the draft text. Enter/blur commits, Escape cancels; an empty draft clears
  // the column's limit.
  const [limitEditor, setLimitEditor] = useState(null);
  const [limitDraft, setLimitDraft] = useState('');
  // Escape cancels; the input unmounts right after, so the blur that follows
  // must not commit the draft.
  const limitCancel = useRef(false);
  // Collapsed columns (per workspace, persisted in localStorage). On the wide
  // layout a collapsed column narrows to a vertical strip; below 1101px the
  // grid re-flows anyway and a collapsed column is just a short header card.
  const wideBoard = useWideBoard();
  const [collapsedColumns, setCollapsedColumns] = useState(() => loadCollapsedColumns(workspaceId));
  useEffect(() => {
    setCollapsedColumns(loadCollapsedColumns(workspaceId));
  }, [workspaceId]);

  const toggleColumnCollapsed = (status) => {
    setCollapsedColumns((current) => {
      const next = new Set(current);
      if (next.has(status)) next.delete(status);
      else next.add(status);
      try {
        window.localStorage.setItem(collapsedStorageKey(workspaceId), JSON.stringify([...next]));
      } catch {
        // localStorage unavailable (private mode etc.): collapse still works,
        // it just won't survive a reload.
      }
      return next;
    });
  };

  // Inline grid tracks so collapsed columns actually free up board width; the
  // CSS min-width only makes sense for the all-expanded six-column layout.
  const boardStyle = wideBoard && collapsedColumns.size > 0
    ? {
      gridTemplateColumns: columns.map((column) => (collapsedColumns.has(column.status)
        ? `${COLLAPSED_TRACK_PX}px`
        : `minmax(${EXPANDED_TRACK_MIN_PX}px, 1fr)`)).join(' '),
      minWidth: columns.reduce((total, column) => total + (collapsedColumns.has(column.status) ? COLLAPSED_TRACK_PX : EXPANDED_TRACK_MIN_PX), BOARD_GAP_PX * (columns.length - 1)),
    }
    : undefined;

  const openLimitEditor = (status) => {
    limitCancel.current = false;
    setLimitDraft(wipLimits[status] != null ? String(wipLimits[status]) : '');
    setLimitEditor(status);
  };

  const cancelLimitEditor = () => {
    limitCancel.current = true;
    setLimitEditor(null);
  };

  const commitLimit = (status) => {
    if (limitEditor !== status) return;
    if (limitCancel.current) { limitCancel.current = false; return; }
    const raw = limitDraft.trim();
    if (raw !== '') {
      const value = Number(raw);
      // Invalid drafts keep the editor open (the placeholder states the range)
      // instead of silently discarding what was typed.
      if (!Number.isInteger(value) || value < WIP_LIMIT_MIN || value > WIP_LIMIT_MAX) return;
    }
    setLimitEditor(null);
    onWipLimitChange?.(status, raw === '' ? null : Number(raw));
  };

  // Manual (default) order respects the persisted rank; sorted views keep the
  // sort order and disable in-column reordering.
  const sortColumnTasks = (list) => (manualOrder
    ? [...list].sort((a, b) => ((a.rank ?? 0) - (b.rank ?? 0)) || ((a.id ?? 0) - (b.id ?? 0)))
    : list);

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
    setDragInfo({ taskId: drag.task.id });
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

  // Compute the drop position inside a column: the first NON-dragged card whose
  // vertical midpoint sits below the pointer wins (drop lands above it); past
  // the last midpoint the card appends to the end.
  const computeDropHint = (drag, column, clientY) => {
    const list = column.querySelector('.column-task-list');
    if (!list) return null;
    const cards = [...list.querySelectorAll('[data-testid="task-card"]')]
      .filter((el) => el.getAttribute('data-task-id') !== String(drag.task.id));
    for (let index = 0; index < cards.length; index += 1) {
      const rect = cards[index].getBoundingClientRect();
      if (clientY < rect.top + rect.height / 2) {
        return { insertIndex: index, beforeId: cards[index].getAttribute('data-task-id') };
      }
    }
    return { insertIndex: cards.length, beforeId: null };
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
    const column = document.elementFromPoint(event.clientX, event.clientY)?.closest('[data-testid="kanban-column"]');
    const status = column?.getAttribute('data-testid-column') || '';
    setDropTarget((current) => current === status ? current : status);
    if (drag.active && column && status && manualOrder) {
      const hint = computeDropHint(drag, column, event.clientY);
      setDropHint((current) => {
        if (!hint) return current ? null : current;
        const next = { status, ...hint };
        if (current && current.status === next.status && current.insertIndex === next.insertIndex && current.beforeId === next.beforeId) return current;
        return next;
      });
    } else if (dropHint) {
      setDropHint(null);
    }
  };

  const handlePointerDragEnd = (event) => {
    const drag = pointerDrag.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const ghost = drag.ghost;
    drag.ghost = null; // clearDrag must not yank the ghost mid-animation
    let moved = false;
    let position = null;
    if (drag.active) {
      const column = document.elementFromPoint(event.clientX, event.clientY)?.closest('[data-testid="kanban-column"]');
      const status = column?.getAttribute('data-testid-column');
      if (status) {
        const hint = manualOrder ? computeDropHint(drag, column, event.clientY) : null;
        const beforeId = hint?.beforeId ? Number(hint.beforeId) : null;
        if (status !== drag.task.status) {
          // Cross-column drop: the position endpoint moves status + rank. In
          // sorted views there is no meaningful in-column position, so the card
          // joins the end of the target column.
          moved = true;
          position = { status, beforeId: manualOrder ? beforeId : null };
        } else if (manualOrder) {
          // Same-column drop: only a real move if the card lands somewhere other
          // than its current slot (directly above the card that follows it, or
          // already at the end).
          const columnTasks = sortColumnTasks(tasks.filter((task) => task.status === status));
          const index = columnTasks.findIndex((task) => task.id === drag.task.id);
          const nextTask = index >= 0 ? columnTasks[index + 1] : null;
          const nextId = nextTask ? nextTask.id : null;
          const noOp = beforeId === nextId || (beforeId == null && nextId == null);
          if (!noOp) {
            moved = true;
            position = { status, beforeId };
          }
        }
      }
    }
    // A pointer interaction that never activated a drag (mouse/pen moved under
    // the 4px threshold, or a touch tap before the long-press timer fired) is a
    // click on the card body: open the task hub. Drags, long-presses, and
    // swipe-scrolls never reach here with drag.active false.
    const wasClick = !drag.active;
    clearDrag(drag);
    setDropTarget('');
    setDropHint(null);
    setDragInfo(null);
    if (wasClick) onTaskOpen?.(drag.task);
    if (moved && position) onTaskReorder?.(drag.task, position);
    if (!ghost) return;
    if (moved) {
      // Fade the ghost out where it was dropped; the real card lands in the
      // new column (or new slot) with a short settle animation (landedTaskId).
      ghost.style.transition = 'opacity .16s ease, transform .16s ease';
      ghost.style.opacity = '0';
      ghost.style.transform += ' scale(.92)';
      window.setTimeout(() => ghost.remove(), 200);
      setLandedTaskId(drag.task.id);
      window.setTimeout(() => setLandedTaskId((current) => (current === drag.task.id ? null : current)), 700);
    } else {
      // Dropped in place (or nowhere): glide the ghost back home.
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
    setDropHint(null);
    setDragInfo(null);
  };

  return (
    <section className="kanban-board" data-testid="kanban-board" aria-label="Kanban board" style={boardStyle}>
      {columns.map((column) => {
        const isCollapsed = collapsedColumns.has(column.status);
        const columnTasks = sortColumnTasks(tasks.filter((task) => task.status === column.status));
        const hintActive = Boolean(dragInfo) && dropHint?.status === column.status;
        const limit = wipLimits[column.status] ?? null;
        const overLimit = limit != null && columnTasks.length > limit;
        const editingLimit = limitEditor === column.status;
        const listItems = [];
        let nonDraggedCount = 0;
        columnTasks.forEach((task, index) => {
          const isDragged = Boolean(dragInfo) && task.id === dragInfo.taskId;
          if (!isDragged && hintActive && nonDraggedCount === dropHint.insertIndex) {
            listItems.push(<li key="__drop-indicator" className="drop-indicator" aria-hidden="true" data-testid="drop-indicator" />);
          }
          listItems.push(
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
            />,
          );
          if (!isDragged) nonDraggedCount += 1;
        });
        if (hintActive && nonDraggedCount === dropHint.insertIndex) {
          listItems.push(<li key="__drop-indicator" className="drop-indicator" aria-hidden="true" data-testid="drop-indicator" />);
        }
        return (
          <section
            key={column.status}
            className={`kanban-column column-${column.marker} ${dropTarget === column.status ? 'is-drop-target' : ''} ${isCollapsed ? 'is-collapsed' : ''}`}
            data-testid="kanban-column"
            data-testid-column={column.status}
            aria-label={column.title}
          >
            <header className="column-header" data-testid="kanban-column-header">
              <div className="column-title"><span className="column-marker">{column.marker}</span><h2>{column.title}</h2></div>
              {editingLimit ? (
                <input
                  className="column-limit-input"
                  data-testid="wip-limit-input"
                  type="number"
                  min={WIP_LIMIT_MIN}
                  max={WIP_LIMIT_MAX}
                  step="1"
                  value={limitDraft}
                  placeholder="1–99"
                  aria-label={`WIP limit for ${column.title}`}
                  // biome-ignore lint/a11y/noAutofocus: the editor only mounts from an explicit click on the count chip, so the focus is user-initiated.
                  autoFocus
                  onChange={(event) => setLimitDraft(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') { event.preventDefault(); commitLimit(column.status); }
                    if (event.key === 'Escape') { event.preventDefault(); cancelLimitEditor(); }
                  }}
                  onBlur={() => commitLimit(column.status)}
                />
              ) : (
                <button
                  type="button"
                  className={`column-count ${overLimit ? 'is-over-limit' : ''} ${limit != null ? 'has-limit' : ''}`}
                  data-testid="column-count"
                  title={isCollapsed
                    ? `${columnTasks.length} tasks. Click to expand the column.`
                    : (limit != null ? `WIP limit: ${limit}. Click to edit.` : 'No WIP limit. Click to set one.')}
                  aria-label={isCollapsed
                    ? `${column.title}: ${columnTasks.length} tasks. Expand column.`
                    : `${column.title}: ${columnTasks.length} tasks${limit != null ? `, WIP limit ${limit}${overLimit ? ', over limit' : ''}` : ''}. Edit WIP limit.`}
                  // A collapsed strip is too narrow for the limit editor, so its
                  // chip expands the column instead.
                  onClick={() => (isCollapsed ? toggleColumnCollapsed(column.status) : openLimitEditor(column.status))}
                >
                  {limit != null ? `${columnTasks.length} / ${limit}` : columnTasks.length}
                </button>
              )}
              <button
                type="button"
                className="column-collapse"
                data-testid="column-collapse"
                aria-expanded={!isCollapsed}
                aria-label={isCollapsed ? `Expand ${column.title}` : `Collapse ${column.title}`}
                title={isCollapsed ? `Expand ${column.title}` : `Collapse ${column.title}`}
                onClick={() => toggleColumnCollapsed(column.status)}
              >
                <span aria-hidden="true">{isCollapsed ? '‹' : '›'}</span>
              </button>
            </header>
            {!isCollapsed && (
              <ul className="column-task-list">
                {listItems.length ? listItems : <li className="column-empty" data-testid="column-empty">Nothing here yet</li>}
              </ul>
            )}
          </section>
        );
      })}
    </section>
  );
}
