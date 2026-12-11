import { useEffect, useMemo, useRef, useState } from 'react';

// Ctrl/Cmd+K command palette: fuzzy-ish search across loaded tasks plus a list
// of quick actions supplied by the app (new task, switch view, toggle theme…).
// An empty query shows every command; typing also matches up to MAX_TASK
// tasks by title/description/labels/assignee/status/type/priority. Arrow keys
// move the active row, Enter runs it, Escape closes (ModalBackdrop's stack).
const MAX_TASK_RESULTS = 8;

function taskMatchesSearch(task, search) {
  if (!search) return false;
  return [task.title, task.description, task.status, task.assigneeName, task.issueType, task.labels, task.priority]
    .some((value) => String(value || '').toLowerCase().includes(search));
}

export default function CommandPalette({ tasks, commands, onSelectTask, onClose }) {
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const listRef = useRef(null);
  const search = query.trim().toLowerCase();

  const matchedCommands = useMemo(
    () => commands.filter((command) => !search
      || [command.label, ...(command.keywords || [])].some((value) => String(value).toLowerCase().includes(search))),
    [commands, search],
  );
  const matchedTasks = useMemo(
    () => (search ? tasks.filter((task) => taskMatchesSearch(task, search)).slice(0, MAX_TASK_RESULTS) : []),
    [tasks, search],
  );

  // Flat result order — commands first, then tasks — so each rendered row can
  // resolve its index into this array for Enter/active-row handling.
  const results = useMemo(
    () => [
      ...matchedCommands.map((command) => ({ kind: 'command', command })),
      ...matchedTasks.map((task) => ({ kind: 'task', task })),
    ],
    [matchedCommands, matchedTasks],
  );

  // biome-ignore lint/correctness/useExhaustiveDependencies: `search` is a trigger only — the body resets the active row whenever the query changes.
  useEffect(() => { setActiveIndex(0); }, [search]);

  // Keep the active row scrolled into view as the arrow keys walk the list.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `results.length` is a trigger only — scrolling must also re-run when the result list shrinks under a stale active row.
  useEffect(() => {
    listRef.current?.querySelector('[data-active="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex, results.length]);

  const runItem = (item) => {
    if (!item) return;
    if (item.kind === 'command') item.command.onRun();
    else onSelectTask(item.task);
    onClose();
  };

  const handleKeyDown = (event) => {
    if (event.key === 'ArrowDown' && results.length > 0) {
      event.preventDefault();
      setActiveIndex((current) => (current + 1) % results.length);
    } else if (event.key === 'ArrowUp' && results.length > 0) {
      event.preventDefault();
      setActiveIndex((current) => (current - 1 + results.length) % results.length);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      runItem(results[activeIndex]);
    }
  };

  return (
    <div className="command-palette" data-testid="command-palette">
      <input
        className="command-palette-input"
        data-testid="command-palette-input"
        type="text"
        value={query}
        placeholder="Search tasks or run a command…"
        aria-label="Command palette: search tasks or run a command"
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={handleKeyDown}
      />
      <div className="command-palette-results" ref={listRef}>
        {results.length === 0 && <p className="command-palette-empty">No matches. Press Esc to close.</p>}
        {matchedCommands.length > 0 && (
          <div className="command-palette-group">
            <p className="command-palette-heading">Commands</p>
            {matchedCommands.map((command, index) => (
              <button
                key={command.id}
                type="button"
                data-testid="command-palette-item"
                data-active={activeIndex === index ? 'true' : undefined}
                className={`command-palette-item ${activeIndex === index ? 'is-active' : ''}`}
                onClick={() => runItem(results[index])}
                onMouseEnter={() => setActiveIndex(index)}
              >
                <span className="command-palette-item-label">{command.label}</span>
                {command.hint && <span className="command-palette-item-hint">{command.hint}</span>}
              </button>
            ))}
          </div>
        )}
        {matchedTasks.length > 0 && (
          <div className="command-palette-group">
            <p className="command-palette-heading">Tasks</p>
            {matchedTasks.map((task, index) => {
              const itemIndex = matchedCommands.length + index;
              const meta = [task.status, task.assigneeName].filter(Boolean).join(' · ');
              return (
                <button
                  key={task.id}
                  type="button"
                  data-testid="command-palette-task"
                  data-active={activeIndex === itemIndex ? 'true' : undefined}
                  className={`command-palette-item ${activeIndex === itemIndex ? 'is-active' : ''}`}
                  onClick={() => runItem(results[itemIndex])}
                  onMouseEnter={() => setActiveIndex(itemIndex)}
                >
                  <span className="command-palette-item-label">{task.title}</span>
                  {meta && <span className="command-palette-item-hint">{meta}</span>}
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}