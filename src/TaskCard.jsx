const statuses = ['Backlog', 'Waiting for Development', 'In Progress', 'On Hold', 'Done Complete', 'Done Cancelled'];
const priorityClass = (priority) => String(priority || 'medium').toLowerCase().replace(/\s+/g, '-');
const issueTypeClass = (issueType) => String(issueType || 'task').toLowerCase().replace(/\s+/g, '-');
const taskLabels = (task) => String(task.labels || '').split(',').map((label) => label.trim()).filter(Boolean);
const assigneeLabel = (task) => {
  if (task.assigneeName) return String(task.assigneeName);
  if (task.assignee && typeof task.assignee === 'object') return String(task.assignee.name || '');
  return task.assignee ? String(task.assignee) : '';
};

export default function TaskCard({ task, justMoved = false, onTaskUpdate, onTaskDelete, onTaskOpen, onPointerDragStart, onPointerDragMove, onPointerDragEnd, onPointerDragCancel }) {
  const priority = task.priority || 'Medium';
  const issueType = task.issueType || 'Task';
  const commentCount = Number(task.commentCount || 0);
  const subtaskCount = Number(task.subtaskCount || 0);
  const subtaskDoneCount = Number(task.subtaskDoneCount || 0);
  const subtaskPercent = subtaskCount > 0 ? Math.round((subtaskDoneCount / subtaskCount) * 100) : 0;
  const labels = taskLabels(task);
  const assignee = assigneeLabel(task);
  const dueDate = task.dueDate ? new Date(`${task.dueDate}T00:00:00`) : null;
  const dueLabel = dueDate && !Number.isNaN(dueDate.getTime())
    ? new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' }).format(dueDate)
    : 'No due date';

  return (
    <li
      className={justMoved ? 'task-card task-card-landed' : 'task-card'}
      data-testid="task-card"
      data-task-id={task.id}
      onPointerDown={onPointerDragStart}
      onPointerMove={onPointerDragMove}
      onPointerUp={onPointerDragEnd}
      onPointerCancel={onPointerDragCancel}
    >
      <div className="task-card-topline">
        <div className="task-card-badges">
          <span className={`issue-badge issue-${issueTypeClass(issueType)}`} data-testid="task-card-issue-type" title={`Issue type: ${issueType}`}>{issueType}</span>
          <span className={`priority-badge priority-${priorityClass(priority)}`} data-testid="task-card-priority">Priority: <span>{priority}</span></span>
          {task.parentTaskId ? <span className="subtask-chip" data-testid="task-card-subtask-chip" title="This task is a subtask">↳ Subtask</span> : null}
        </div>
        <div className="task-card-actions">
          <button className="icon-button task-comment-button" type="button" aria-label={`Open details and comments for ${task.title || 'task'}`} data-testid="task-card-comments" onClick={() => onTaskOpen?.(task)}><span aria-hidden="true">💬</span>{commentCount > 0 && <span className="comment-count">{commentCount}</span>}</button>
          <span className="drag-handle" aria-hidden="true" title="Drag to move (or use the status dropdown)">⠿</span>
          <button className="icon-button task-delete-button" type="button" aria-label={`Delete ${task.title || 'task'}`} onClick={() => onTaskDelete?.(task)}>×</button>
        </div>
      </div>
      <h3 data-testid="task-card-title">{task.title || 'Untitled task'}</h3>
      <p className="task-description" data-testid="task-card-description">{task.description || 'No description provided.'}</p>
      {labels.length > 0 && (
        <div className="task-labels" data-testid="task-card-labels">
          {labels.map((label) => <span key={label} className="task-label">{label}</span>)}
        </div>
      )}
      {subtaskCount > 0 && (
        <div className="subtask-rollup" data-testid="task-subtask-rollup" title={`${subtaskDoneCount} of ${subtaskCount} subtasks complete`}>
          <span className="subtask-rollup-bar" aria-hidden="true"><span style={{ width: `${subtaskPercent}%` }} /></span>
          <span className="subtask-rollup-text" data-testid="task-subtask-rollup-text">{subtaskDoneCount}/{subtaskCount} subtasks</span>
        </div>
      )}
      <div className="task-card-footer"><span className="task-date"><span aria-hidden="true">◷</span> {dueLabel}</span>{assignee && <span className="task-assignee" data-testid="task-card-assignee" title={assignee}>{assignee.slice(0, 1).toUpperCase()}</span>}</div>
      <label className="task-status-label"><span className="sr-only">Move task to status</span><select className="task-status-dropdown" aria-label={`Move ${task.title || 'task'} to status`} value={task.status || 'Backlog'} onChange={(event) => onTaskUpdate?.({ ...task, status: event.target.value })}>{statuses.map((status) => <option key={status} value={status}>{status}</option>)}</select></label>
    </li>
  );
}