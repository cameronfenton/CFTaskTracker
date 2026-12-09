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

export default function KanbanBoard({ tasks = [], onTaskUpdate, onTaskDelete, onTaskOpen }) {
  const [dropTarget, setDropTarget] = useState('');
  const pointerDrag = useRef(null);

  const handlePointerDragStart = (event, task) => {
    if (event.button !== undefined && event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    pointerDrag.current = { pointerId: event.pointerId, task };
    event.currentTarget.closest('.task-card')?.classList.add('is-dragging');
  };

  const handlePointerDragMove = (event) => {
    if (pointerDrag.current?.pointerId !== event.pointerId) return;
    const column = document.elementFromPoint(event.clientX, event.clientY)?.closest('[data-testid-column]');
    const status = column?.getAttribute('data-testid-column') || '';
    setDropTarget((current) => current === status ? current : status);
  };

  const handlePointerDragEnd = (event) => {
    if (pointerDrag.current?.pointerId !== event.pointerId) return;
    const task = pointerDrag.current.task;
    const column = document.elementFromPoint(event.clientX, event.clientY)?.closest('[data-testid-column]');
    const status = column?.getAttribute('data-testid-column');
    if (status && status !== task.status) onTaskUpdate?.({ ...task, status });
    event.currentTarget.closest('.task-card')?.classList.remove('is-dragging');
    pointerDrag.current = null;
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
                  onPointerDragStart={(event) => handlePointerDragStart(event, task)}
                  onPointerDragMove={handlePointerDragMove}
                  onPointerDragEnd={handlePointerDragEnd}
                />
              )) : <li className="column-empty" data-testid="column-empty">Nothing here yet</li>}
            </ul>
          </section>
        );
      })}
    </section>
  );
}
