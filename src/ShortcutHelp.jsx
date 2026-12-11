// Keyboard-shortcut reference overlay (opened with `?` or from the command
// palette). Static content — Escape/outside-click dismissal comes from the
// ModalBackdrop wrapper in App.jsx.
const isApple = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

const SHORTCUTS = [
  { keys: isApple ? ['⌘', 'K'] : ['Ctrl', 'K'], description: 'Open the command palette — search tasks, run actions' },
  { keys: ['C'], description: 'Create a new task' },
  { keys: ['/'], description: 'Jump to the task search box' },
  { keys: ['?'], description: 'Show this shortcut list' },
  { keys: ['↑', '↓', '←', '→'], description: 'Move focus between board cards' },
  { keys: [...(isApple ? ['⌘'] : ['Ctrl']), 'arrows'], description: 'Move the focused card — left/right to another column, up/down to reorder' },
  { keys: ['Enter'], description: 'Open the focused card' },
  { keys: ['Esc'], description: 'Close any dialog' },
];

export default function ShortcutHelp({ onClose }) {
  return (
    <div className="shortcut-help" data-testid="shortcut-help">
      <h2>Keyboard shortcuts</h2>
      <ul className="shortcut-help-list">
        {SHORTCUTS.map((shortcut) => (
          <li key={shortcut.description} className="shortcut-help-row">
            <span className="shortcut-help-keys">
              {shortcut.keys.map((key) => <kbd key={key}>{key}</kbd>)}
            </span>
            <span className="shortcut-help-description">{shortcut.description}</span>
          </li>
        ))}
      </ul>
      <button type="button" className="button button-quiet shortcut-help-close" onClick={onClose}>Close</button>
    </div>
  );
}