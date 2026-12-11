import { useEffect, useMemo, useRef, useState } from 'react';

// Calendar view (todo.md Phase 14): a month grid of due dates derived from the
// already-loaded task list — the same client-side scope as the board and My
// Work views. It receives the board's *filtered* task list (visibleTasks), so
// search/priority/type/sprint/overdue filters all apply here too.
//
// Layout choices:
// - Fixed 6 rows × 7 columns; weeks start on **Monday** (ISO 8601), so the
//   weekday header runs Mon → Sun and the grid offset uses (getDay() + 6) % 7.
// - Tasks are placed on `dueDate` ('YYYY-MM-DD' TEXT — lexicographic compare is
//   safe). Open *and* done tasks show; undated tasks are ignored and surfaced
//   as an "n undated" chip that jumps back to the board.
// - Each day lists up to MAX_CHIPS_PER_DAY chips; "+n more" opens a day
//   popover with the full list plus a per-row date input (click-to-move, the
//   touch/keyboard equivalent of dragging).
// - Drag: native HTML5 drag-and-drop (the board's custom pointer-drag helpers
//   are column/rank-specific and don't generalize cleanly). Dropping a chip on
//   another day PUTs the new dueDate through App's optimistic updateTask.
const doneStatuses = ['Done Complete', 'Done Cancelled'];
const WEEKDAY_LABELS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const MAX_CHIPS_PER_DAY = 3;
const priorities = ['Lowest', 'Low', 'Medium', 'High', 'Highest', 'Urgent'];
const priorityClass = (priority) => String(priority || 'medium').toLowerCase().replace(/\s+/g, '-');

// Local-date string: toISOString() is UTC and would be off by one near
// midnight (same reasoning as MyWorkView / the status strip in App.jsx).
const pad2 = (value) => String(value).padStart(2, '0');
const dateKey = (year, month, day) => `${year}-${pad2(month + 1)}-${pad2(day)}`;
const localToday = () => {
  const now = new Date();
  return dateKey(now.getFullYear(), now.getMonth(), now.getDate());
};

const isOpenTask = (task) => !doneStatuses.includes(task.status);
// YYYY-MM-DD strings compare lexicographically, so < is a safe date test.
const isOverdueTask = (task, today) => Boolean(task.dueDate) && task.dueDate < today && isOpenTask(task);

const formatLongDate = (key) => {
  const date = new Date(`${key}T00:00:00`);
  if (Number.isNaN(date.getTime())) return key;
  return new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric' }).format(date);
};

// Fixed 6×7 grid for the given month; leading/trailing cells carry adjacent
// months' days (rendered muted, not drop targets, no chips).
const buildGrid = (year, month) => {
  const offset = (new Date(year, month, 1).getDay() + 6) % 7; // Monday = 0
  const cells = [];
  for (let index = 0; index < 42; index += 1) {
    const date = new Date(year, month, 1 - offset + index);
    cells.push({
      key: dateKey(date.getFullYear(), date.getMonth(), date.getDate()),
      day: date.getDate(),
      inMonth: date.getMonth() === month,
    });
  }
  return cells;
};

function TaskChip({ task, today, isDragging, onOpen, onDragStart, onDragEnd }) {
  const overdue = isOverdueTask(task, today);
  return (
    <button
      type="button"
      className={`calendar-chip cal-prio-${priorityClass(task.priority)}${overdue ? ' is-alert' : ''}${isDragging ? ' is-dragging' : ''}`}
      draggable
      data-testid="calendar-task-chip"
      data-task-id={task.id}
      title={`Open “${task.title || 'task'}” — or drag to another day to reschedule`}
      onClick={onOpen}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
    >
      <span className="calendar-chip-title">{task.title || 'Untitled task'}</span>
    </button>
  );
}

export default function CalendarView({ tasks, onTaskOpen, onTaskUpdate, onOpenBoard }) {
  const today = useMemo(localToday, []);
  const [cursor, setCursor] = useState(() => {
    const now = new Date();
    return { year: now.getFullYear(), month: now.getMonth() };
  });
  const [popoverDate, setPopoverDate] = useState(null);
  const [dragTaskId, setDragTaskId] = useState(null);
  const [dropDate, setDropDate] = useState(null);
  const gridRef = useRef(null);

  const monthLabel = useMemo(
    () => new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric' }).format(new Date(cursor.year, cursor.month, 1)),
    [cursor],
  );
  const grid = useMemo(() => buildGrid(cursor.year, cursor.month), [cursor]);

  // dueDate → tasks, most urgent first within each day.
  const byDate = useMemo(() => {
    const map = new Map();
    for (const task of tasks) {
      if (!task.dueDate) continue;
      if (!map.has(task.dueDate)) map.set(task.dueDate, []);
      map.get(task.dueDate).push(task);
    }
    for (const list of map.values()) {
      list.sort((a, b) => priorities.indexOf(b.priority || 'Medium') - priorities.indexOf(a.priority || 'Medium')
        || String(a.title || '').localeCompare(String(b.title || '')) || a.id - b.id);
    }
    return map;
  }, [tasks]);

  const undatedCount = useMemo(() => tasks.filter((task) => !task.dueDate).length, [tasks]);
  const datedCount = useMemo(() => tasks.filter((task) => task.dueDate).length, [tasks]);

  // Day popover: close on Escape or a pointerdown outside the grid (the "+n
  // more" buttons live inside it, so the toggle stays a toggle).
  useEffect(() => {
    if (!popoverDate) return undefined;
    const onKeyDown = (event) => { if (event.key === 'Escape') setPopoverDate(null); };
    const onPointerDown = (event) => {
      if (gridRef.current && !gridRef.current.contains(event.target)) setPopoverDate(null);
    };
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('pointerdown', onPointerDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('pointerdown', onPointerDown);
    };
  }, [popoverDate]);

  const goMonth = (delta) => {
    setPopoverDate(null);
    setCursor(({ year, month }) => {
      const next = month + delta;
      if (next < 0) return { year: year - 1, month: 11 };
      if (next > 11) return { year: year + 1, month: 0 };
      return { year, month: next };
    });
  };

  const goToday = () => {
    setPopoverDate(null);
    const now = new Date();
    setCursor({ year: now.getFullYear(), month: now.getMonth() });
  };

  // Optimistic reschedule through App's updateTask (local flip → PUT →
  // restore + error toast on failure). No-op when the date is unchanged.
  const reschedule = (task, newDate) => {
    if (!newDate || newDate === task.dueDate) return;
    onTaskUpdate?.({ ...task, dueDate: newDate });
  };

  const handleDrop = (event, cell) => {
    if (!cell.inMonth) return;
    event.preventDefault();
    const id = Number(event.dataTransfer.getData('text/plain'));
    const task = tasks.find((candidate) => candidate.id === id);
    setDragTaskId(null);
    setDropDate(null);
    if (task) reschedule(task, cell.key);
  };

  return (
    <div className="calendar-view" data-testid="calendar-view">
      <header className="calendar-header" data-testid="calendar-header">
        <h2 className="calendar-month" data-testid="calendar-month-label">{monthLabel}</h2>
        <div className="calendar-nav">
          <button type="button" className="button button-quiet calendar-nav-button" data-testid="calendar-prev" aria-label="Previous month" onClick={() => goMonth(-1)}>‹</button>
          <button type="button" className="button button-quiet" data-testid="calendar-today" onClick={goToday}>Today</button>
          <button type="button" className="button button-quiet calendar-nav-button" data-testid="calendar-next" aria-label="Next month" onClick={() => goMonth(1)}>›</button>
        </div>
        {undatedCount > 0 && (
          <button
            type="button"
            className="button button-quiet calendar-undated"
            data-testid="calendar-undated-chip"
            title={`${undatedCount} visible task${undatedCount === 1 ? '' : 's'} without a due date — open them on the board`}
            onClick={() => onOpenBoard?.()}
          >
            {undatedCount} undated
          </button>
        )}
      </header>

      {datedCount === 0 ? (
        <p className="calendar-empty" data-testid="calendar-empty">No visible tasks have a due date. {undatedCount > 0 ? 'Use the “undated” chip above to open them on the board.' : 'Set a due date on a task to see it here.'}</p>
      ) : null}

      <div className="calendar-weekdays" aria-hidden="true">
        {WEEKDAY_LABELS.map((label) => <span key={label} className="calendar-weekday">{label}</span>)}
      </div>

      <div className="calendar-grid" data-testid="calendar-grid" ref={gridRef}>
        {grid.map((cell) => {
          const list = byDate.get(cell.key) || [];
          const overflow = list.length - MAX_CHIPS_PER_DAY;
          const popoverOpen = popoverDate === cell.key;
          const isDropTarget = Boolean(dragTaskId) && cell.inMonth && cell.key === dropDate;
          return (
            // biome-ignore lint/a11y/noStaticElementInteractions: day cells are native HTML5 drag-drop targets; dropping is a pointer convenience — the popover's per-row date input provides the keyboard/touch path
            <div
              key={cell.key}
              className={`calendar-day${cell.inMonth ? '' : ' is-outside'}${cell.key === today ? ' is-today' : ''}${isDropTarget ? ' is-drop-target' : ''}`}
              data-testid="calendar-day"
              data-date={cell.key}
              onDragOver={(event) => {
                if (!dragTaskId || !cell.inMonth) return;
                event.preventDefault();
                event.dataTransfer.dropEffect = 'move';
                if (dropDate !== cell.key) setDropDate(cell.key);
              }}
              onDrop={(event) => handleDrop(event, cell)}
            >
              <div className="calendar-day-head">
                <span className="calendar-day-number">{cell.day}</span>
                {list.length > 0 && <span className="calendar-day-count" data-testid="calendar-day-count">{list.length}</span>}
              </div>
              <div className="calendar-day-chips">
                {cell.inMonth && list.slice(0, MAX_CHIPS_PER_DAY).map((task) => (
                  <TaskChip
                    key={task.id}
                    task={task}
                    today={today}
                    isDragging={dragTaskId === task.id}
                    onOpen={() => onTaskOpen?.(task)}
                    onDragStart={(event) => {
                      event.dataTransfer.setData('text/plain', String(task.id));
                      event.dataTransfer.effectAllowed = 'move';
                      setDragTaskId(task.id);
                    }}
                    onDragEnd={() => { setDragTaskId(null); setDropDate(null); }}
                  />
                ))}
                {cell.inMonth && overflow > 0 && (
                  <button
                    type="button"
                    className="calendar-more"
                    data-testid="calendar-more-button"
                    aria-expanded={popoverOpen}
                    onClick={() => setPopoverDate(popoverOpen ? null : cell.key)}
                  >
                    +{overflow} <span className="calendar-more-word">more</span>
                  </button>
                )}
              </div>
              {popoverOpen && (
                <div className="calendar-day-popover" data-testid="calendar-day-popover" role="dialog" aria-label={`Tasks due ${formatLongDate(cell.key)}`}>
                  <div className="calendar-popover-head">
                    <strong>{formatLongDate(cell.key)}</strong>
                    <button type="button" className="calendar-popover-close" aria-label="Close day popover" onClick={() => setPopoverDate(null)}>×</button>
                  </div>
                  <ul className="calendar-popover-list">
                    {list.map((task) => (
                      <li key={task.id} className="calendar-popover-row" data-testid="calendar-popover-row" data-task-id={task.id}>
                        <button type="button" className="calendar-popover-open" onClick={() => { setPopoverDate(null); onTaskOpen?.(task); }}>
                          {task.title || 'Untitled task'}
                        </button>
                        <input
                          type="date"
                          className="calendar-popover-move"
                          data-testid="calendar-popover-move"
                          value={task.dueDate || ''}
                          aria-label={`Move “${task.title || 'task'}” to another date`}
                          onChange={(event) => { reschedule(task, event.target.value); if (event.target.value) setPopoverDate(null); }}
                        />
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}