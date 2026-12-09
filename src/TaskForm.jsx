import { useState } from 'react';

const TaskForm = ({ onCreate, onClose }) => {
  const priorityOptions = ['Lowest', 'Low', 'Medium', 'High', 'Highest', 'Urgent'];
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [priority, setPriority] = useState('Medium');
  const [dueDate, setDueDate] = useState('');
  const [validationError, setValidationError] = useState('');

  const isValidDueDate = (value) => {
    if (!value) return true;
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
    if (!match) return false;
    const date = new Date(value);
    return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
  };

  const submitTask = () => {
    if (!title.trim()) {
      setValidationError('Title is required.');
      return;
    }
    if (!priorityOptions.includes(priority)) {
      setValidationError('Please select a valid priority.');
      return;
    }
    if (!isValidDueDate(dueDate)) {
      setValidationError('Due date must be in YYYY-MM-DD format.');
      return;
    }

    const newTask = {
      title: title.trim(),
      description: description.trim(),
      priority,
      dueDate: dueDate || null,
      status: 'Backlog',
    };

    if (onCreate) onCreate(newTask);
    if (onClose) onClose();
  };

  return (
    <div className="task-form-modal" data-testid="task-form-modal" role="dialog" aria-label="Create task">
      <h2>Create Task</h2>
      <input type="text" placeholder="Task title" onChange={(e) => { setTitle(e.target.value); setValidationError(''); }} />
      <input type="text" placeholder="Description" onChange={(e) => { setDescription(e.target.value); setValidationError(''); }} />
      <select value={priority} onChange={(e) => { setPriority(e.target.value); setValidationError(''); }}>
        {priorityOptions.map(option => (
          <option key={option} value={option}>{option}</option>
        ))}
      </select>
      <input type="date" placeholder="Due date (YYYY-MM-DD)" onChange={(e) => { setDueDate(e.target.value); setValidationError(''); }} />
      {validationError && <p>{validationError}</p>}
      <button type="button" onClick={submitTask}>Create Task</button>
      <button type="button" onClick={() => { if (onClose) onClose(); }}>Cancel</button>
    </div>
  );
};

export default TaskForm;
