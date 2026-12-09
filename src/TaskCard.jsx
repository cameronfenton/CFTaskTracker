const statuses = ['Backlog', 'Waiting for Development', 'In Progress', 'On Hold', 'Done Complete', 'Done Cancelled'];
const priorityClass = (priority) => String(priority || 'medium').toLowerCase().replace(/\s+/g, '-');

export default function TaskCard({ task, onTaskUpdate, onTaskDelete, onPointerDragStart, onPointerDragMove, onPointerDragEnd }) {
  const priority = task.priority || 'Medium';
  const dueDate = task.dueDate ? new Date(`${task.dueDate}T00:00:00`) : null;
  const dueLabel = dueDate && !Number.isNaN(dueDate.getTime())
    ? new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' }).format(dueDate)
    : 'No due date';

  return (
    <li
      className="task-card"
      data-testid="task-card"
      data-task-id={task.id}
    >
      <div className="task-card-topline">
        <span className={`priority-badge priority-${priorityClass(priority)}`} data-testid="task-card-priority">Priority: <span>{priority}</span></span>
        <div className="task-card-actions">
          <button className="drag-handle" type="button" aria-label={`Drag ${task.title || 'task'} to another status`} title="Drag to move" onPointerDown={onPointerDragStart} onPointerMove={onPointerDragMove} onPointerUp={onPointerDragEnd} onPointerCancel={onPointerDragEnd}><span aria-hidden="true">⠿</span></button>
          <button className="icon-button task-delete-button" type="button" aria-label={`Delete ${task.title || 'task'}`} onClick={() => onTaskDelete?.(task)}>×</button>
        </div>
      </div>
      <h3 data-testid="task-card-title">{task.title || 'Untitled task'}</h3>
      <p className="task-description" data-testid="task-card-description">{task.description || 'No description provided.'}</p>
      <div className="task-card-footer"><span className="task-date"><span aria-hidden="true">◷</span> {dueLabel}</span>{task.assignee && <span className="task-assignee">{String(task.assignee.name || task.assignee).slice(0, 1).toUpperCase()}</span>}</div>
      <label className="task-status-label"><span className="sr-only">Move task to status</span><select className="task-status-dropdown" aria-label={`Move ${task.title || 'task'} to status`} value={task.status || 'Backlog'} onChange={(event) => onTaskUpdate?.({ ...task, status: event.target.value })}>{statuses.map((status) => <option key={status} value={status}>{status}</option>)}</select></label>
    </li>
  );
}
