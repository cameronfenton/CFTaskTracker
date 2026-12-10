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
  const boardRef = useRef(null);
  const [dropTarget, setDropTarget] = useState('');
  const [landedTaskId, setLandedTaskId] = useState(null);
  // Keyboard movement (a11y pass): the id of the card whose DOM node should
  // receive focus after the next render (the card moves to a new column's
  // list, so React remounts it and focus would otherwise be lost), and the
  // polite live-region text announcing moves to screen readers.
  const [pendingFocusId, setPendingFocusId] = useState(null);
  const [announcement, setAnnouncement] = useState('');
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

  // Re-focus the moved card once it has re-rendered in its new column.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `tasks` is a trigger-only dep — the effect reads the DOM, and must re-run when the reorder lands in a later render than the setPendingFocusId.
  useEffect(() => {
    if (pendingFocusId == null) return;
    boardRef.current?.querySelector(`[data-testid="task-card"][data-task-id="${pendingFocusId}"]`)?.focus();
    setPendingFocusId(null);
  }, [pendingFocusId, tasks]);

  const focusCardById = (taskId) => {
    boardRef.current?.querySelector(`[data-testid="task-card"][data-task-id="${taskId}"]`)?.focus();
  };

  // Keyboard movement (a11y pass). Cards are focusable list items. Plain arrow
  // keys rove focus (up/down within a column; left/right across columns,
  // skipping empty ones and clamping the row index); Ctrl/Cmd + arrows MOVE the
  // card: left/right relocate it to the adjacent column appended at the end
  // (matching a cross-column drag), up/down reorder within the column (manual
  // order only — sorted views have no meaningful in-column position, same rule
  // as pointer drags). Enter/Space opens the task hub, mirroring a click on the
  // card body. Moves go through the same onTaskReorder endpoint as drags;
  // pendingFocusId re-focuses the card after it remounts in its new column and
  // the live region announces the result.
  const handleCardKeyDown = (event, task, index, columnTasks) => {
    // Inner controls (comment/delete/assignee buttons, the status select) own
    // their own keys; only the card element itself handles these shortcuts.
    if (event.target !== event.currentTarget) return;
    const title = task.title || 'Task';
    const moveModifier = event.ctrlKey || event.metaKey;
    const columnIndex = columns.findIndex((column) => column.status === task.status);

    if (!moveModifier) {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        onTaskOpen?.(task);
        return;
      }
      let target = null;
      if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
        const nextIndex = index + (event.key === 'ArrowDown' ? 1 : -1);
        if (nextIndex >= 0 && nextIndex < columnTasks.length) target = columnTasks[nextIndex];
      } else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        const direction = event.key === 'ArrowRight' ? 1 : -1;
        // Rove across columns, skipping empty ones, clamped to the row index.
        for (let next = columnIndex + direction; next >= 0 && next < columns.length; next += direction) {
          const list = sortColumnTasks(tasks.filter((item) => item.status === columns[next].status));
          if (list.length) {
            target = list[Math.min(index, list.length - 1)];
            break;
          }
        }
      } else {
        return;
      }
      if (!target) return; // at the edge: let the page scroll instead
      event.preventDefault();
      focusCardById(target.id);
      return;
    }

    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      const targetIndex = columnIndex + (event.key === 'ArrowRight' ? 1 : -1);
      if (targetIndex < 0 || targetIndex >= columns.length) return;
      event.preventDefault();
      const target = columns[targetIndex];
      // A collapsed column hides its list — expand it so the card (and the
      // re-focus effect) has somewhere to land.
      if (collapsedColumns.has(target.status)) toggleColumnCollapsed(target.status);
      const targetCount = tasks.filter((item) => item.status === target.status).length;
      onTaskReorder?.(task, { status: target.status, beforeId: null });
      setLandedTaskId(task.id);
      window.setTimeout(() => setLandedTaskId((current) => (current === task.id ? null : current)), 700);
      setPendingFocusId(task.id);
      setAnnouncement(`${title} moved to ${target.title}, position ${targetCount + 1} of ${targetCount + 1}.`);
      return;
    }
    if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      const direction = event.key === 'ArrowDown' ? 1 : -1;
      const nextIndex = index + direction;
      if (nextIndex < 0 || nextIndex >= columnTasks.length) return;
      event.preventDefault();
      if (!manualOrder) {
        setAnnouncement('Reordering within a column requires manual sort order.');
        return;
      }
      // Swap with the neighbour: land directly above the card being passed
      // (moving up), or above the card after it (moving down; null = end).
      const beforeId = direction === -1
        ? columnTasks[index - 1].id
        : (columnTasks[index + 2]?.id ?? null);
      onTaskReorder?.(task, { status: task.status, beforeId });
      setPendingFocusId(task.id);
      setAnnouncement(`${title} moved ${direction === -1 ? 'up' : 'down'} in ${columns[columnIndex].title}, position ${nextIndex + 1} of ${columnTasks.length}.`);
    }
  };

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
    <section className="kanban-board" ref={boardRef} data-testid="kanban-board" aria-label="Kanban board" style={boardStyle}>
      <span id="board-keyboard-help" className="sr-only">Kanban cards: arrow keys move focus between cards. Hold Control (or Command) and press an arrow key to move the focused card: left and right relocate it to the neighbouring column, up and down reorder it within the column. Enter or Space opens the task.</span>
      <span className="sr-only" role="status" aria-live="polite" data-testid="board-announcer">{announcement}</span>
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
              keyboardHelpId="board-keyboard-help"
              onCardKeyDown={(event) => handleCardKeyDown(event, task, index, columnTasks)}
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
