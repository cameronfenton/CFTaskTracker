import { test, expect } from '@playwright/test';

const testAccount = { name: 'CFTaskTracker Test', email: 'cftasktracker.e2e@example.test', password: 'CFTaskTracker-E2E-Pass-2026!' };

async function signInForTest(page) {
  await page.goto('/');
  await page.evaluate(async (account) => {
    const base = 'http://localhost:5002';
    const send = (path, body, workspaceId) => fetch(`${base}${path}`, {
      method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json', ...(workspaceId ? { 'X-Workspace-ID': String(workspaceId) } : {}) }, body: JSON.stringify(body),
    });
    let response = await send('/api/auth/login', { email: account.email, password: account.password });
    if (response.status === 401) response = await send('/api/auth/register', account);
    if (!response.ok) throw new Error(`Could not prepare the test account (${response.status}).`);
    const session = await response.json();
    const workspaceId = session.activeWorkspaceId;
    const tasksResponse = await fetch(`${base}/api/tasks?limit=100`, { credentials: 'include', headers: { 'X-Workspace-ID': String(workspaceId) } });
    const tasks = await tasksResponse.json();
    const remaining = [];
    for (const task of tasks.items || []) {
      // Prefix match: the hub test renames the task mid-run, and the renamed
      // leftover must still be cleaned up on the next run.
      if (task.title.startsWith('Playwright Test Task')) {
        await fetch(`${base}/api/tasks/${task.id}`, { method: 'DELETE', credentials: 'include', headers: { 'X-Workspace-ID': String(workspaceId) } });
      } else {
        remaining.push(task);
      }
    }
    if (!remaining.some((task) => task.status === 'Backlog')) {
      await send('/api/tasks', { title: 'E2E starter task', description: 'Ready for board checks', status: 'Backlog', priority: 'Medium' }, workspaceId);
    }
  }, testAccount);
  await page.goto('/');
  await page.waitForSelector('[data-testid="task-board"]');
}

test.beforeEach(async ({ page }) => signInForTest(page));

test('should display the correct number of columns', async ({ page }) => {
  await page.goto('/');

  // Wait for the Kanban board to mount
  await page.waitForSelector('[data-testid="task-board"]', { timeout: 300000 });

  // Count the number of columns using the deterministic Playwright selector.
  const columnCount = await page.$$eval('[data-testid="kanban-column"]', columns => columns.length);

  // Assert that all six Kanban columns are present.
  expect(columnCount).toBe(6);
});

test('creates a task, opens the hub from a card click, and round-trips an edit', async ({ page }) => {
  await page.goto('/');
  await page.waitForSelector('[data-testid="task-board"]');

  // Open the task creation form
  await page.getByText('Add Task').click();

  // Fill in the task form fields
  await page.getByPlaceholder('Task title').fill('Playwright Test Task');
  await page.getByPlaceholder('Description').fill('Created by Playwright');

  // Submit the form
  await page.getByRole('button', { name: 'Create Task' }).click();

  // Wait for the task card to render
  await page.waitForSelector('[data-testid="task-card"]');

  // The Backlog column is the first kanban-column in DOM order
  const backlogColumn = page.locator('[data-testid="kanban-column"]').nth(0);
  const createdCard = backlogColumn.locator('[data-testid="task-card"]').filter({ hasText: 'Playwright Test Task' });
  await expect(createdCard).toBeVisible();

  // U1: a plain click on the card body (no drag) opens the task hub with the
  // task's current values pre-filled into the editable fields.
  await createdCard.locator('[data-testid="task-card-title"]').click();
  const hub = page.getByTestId('task-details-modal');
  await expect(hub).toBeVisible();
  await expect(page.getByTestId('task-hub-title')).toHaveValue('Playwright Test Task');
  await expect(page.getByTestId('task-hub-description')).toHaveValue('Created by Playwright');

  // Edit several fields and save; the hub stays open showing the saved values.
  await page.getByTestId('task-hub-title').fill('Playwright Test Task Edited');
  await page.getByTestId('task-hub-priority').selectOption('High');
  await page.getByTestId('task-hub-labels').fill('e2e, hub-test');
  await page.getByTestId('task-hub-save').click();
  await expect(page.getByTestId('toast')).toHaveText('Task updated');
  await expect(page.getByTestId('task-hub-saved')).toBeVisible();
  await expect(page.getByTestId('task-hub-save')).toBeDisabled();

  // The edit round-trips through PUT /api/tasks/{id} (labels arrive sorted).
  const persisted = await page.evaluate(async () => {
    const base = 'http://localhost:5002';
    const session = await (await fetch(`${base}/api/auth/me`, { credentials: 'include' })).json();
    const headers = { 'X-Workspace-ID': String(session.activeWorkspaceId) };
    const tasks = await (await fetch(`${base}/api/tasks?limit=200`, { credentials: 'include', headers })).json();
    const task = (tasks.items || []).find((item) => item.title === 'Playwright Test Task Edited');
    return task ? { priority: task.priority, labels: task.labels } : null;
  });
  expect(persisted).toEqual({ priority: 'High', labels: 'e2e,hub-test' });

  // The board reflects the save too.
  await expect(page.locator('[data-testid="task-card-title"]', { hasText: 'Playwright Test Task Edited' })).toBeVisible();

  // Close the hub, then U2: 💬 reopens it scrolled to Comments with the
  // textarea focused.
  await page.keyboard.press('Escape');
  await expect(hub).toBeHidden();
  const editedCard = page.locator('[data-testid="task-card"]').filter({ hasText: 'Playwright Test Task Edited' });
  await editedCard.getByTestId('task-card-comments').click();
  await expect(hub).toBeVisible();
  await expect(page.getByTestId('task-comment-input')).toBeFocused();

  // Rich comments: @mention autocomplete. Escape closes the dropdown without
  // closing the hub (stopPropagation shields ModalBackdrop's document listener).
  const commentInput = page.getByTestId('task-comment-input');
  await commentInput.fill('hey @CFT');
  const mentionOption = page.getByTestId('mention-option');
  await expect(page.getByTestId('mention-menu')).toBeVisible();
  await expect(mentionOption).toContainText(testAccount.name);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('mention-menu')).toBeHidden();
  await expect(hub).toBeVisible();

  // Enter inserts the lowercase token the backend matcher recognizes (the
  // text before @ stays; a trailing space separates the mention). The
  // dropdown is reopened with real keystrokes — a fill() of the SAME value
  // is suppressed by React's input value tracking, so no change event fires.
  await page.keyboard.press('Backspace');
  await page.keyboard.type('T');
  await expect(page.getByTestId('mention-menu')).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(commentInput).toHaveValue('hey @cftasktracker ');

  // Preview renders the markdown subset as safe React nodes (no raw markup).
  await commentInput.fill('**bold** `code` [site](https://example.com) @cftasktracker');
  await page.getByTestId('task-comment-preview-toggle').click();
  const preview = page.getByTestId('task-comment-preview');
  await expect(preview.locator('strong')).toHaveText('bold');
  await expect(preview.locator('code')).toHaveText('code');
  await expect(preview.getByRole('link')).toHaveAttribute('href', 'https://example.com');
  await expect(preview.getByTestId('comment-mention-button')).toHaveText('@cftasktracker');
  await expect(preview).not.toContainText('**bold**');

  // Posting keeps the rendered markup in the comment list.
  await page.getByTestId('task-comment-preview-toggle').click();
  await page.getByTestId('task-comment-submit').click();
  const posted = page.getByTestId('task-comment-body').last();
  await expect(posted.locator('strong')).toHaveText('bold');
  await expect(posted.locator('code')).toHaveText('code');
  await expect(posted.getByTestId('comment-mention-button')).toHaveText('@cftasktracker');
});

test('filters tasks by search query and priority', async ({ page }) => {
  await page.goto('/');
  await page.waitForSelector('[data-testid="task-card"]');

  // Read the first task card to derive a search term and its priority
  const firstCard = await page.locator('[data-testid="task-card"]').first();
  const titleText = await firstCard.locator('[data-testid="task-card-title"]').innerText();
  const descriptionText = await firstCard.locator('[data-testid="task-card-description"]').innerText();
  const priorityText = await firstCard.locator('[data-testid="task-card-priority"]').innerText();
  const cardText = `${titleText} ${descriptionText} ${priorityText}`;
  const searchQuery = cardText.trim().split(/\s+/)[0];

  // Type the search query into the toolbar search input
  await page.getByTestId('task-search').fill(searchQuery);

  // Click the matching priority filter button inside the priority-filters container
  const priorityFilters = page.locator('[data-testid="priority-filters"]');
  const priorityMatch = cardText.match(/Priority:\s*(\w+)/);
  const priority = priorityMatch ? priorityMatch[1] : 'Medium';
  await priorityFilters.getByText(priority, { exact: true }).click();

  // Verify at least one filtered card remains and it matches the query
  const filteredCards = page.locator('[data-testid="task-card"]');
  const filteredCount = await filteredCards.count();
  expect(filteredCount).toBeGreaterThan(0);

  const firstFilteredCard = await filteredCards.first();
  const firstFilteredTitle = await firstFilteredCard.locator('[data-testid="task-card-title"]').innerText();
  const firstFilteredDescription = await firstFilteredCard.locator('[data-testid="task-card-description"]').innerText();
  const firstFiltered = `${firstFilteredTitle} ${firstFilteredDescription}`;
  expect(firstFiltered.toLowerCase()).toContain(searchQuery.toLowerCase());
});

test('switches themes and remembers dark mode', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('.brand strong')).toHaveText('CFTaskTracker');
  // Default mode is auto; Playwright emulates a light system preference.
  await expect.poll(() => page.locator('.app-shell').evaluate((element) => getComputedStyle(element).backgroundColor)).toBe('rgb(244, 250, 247)');
  const toggle = page.getByTestId('theme-toggle');
  await toggle.click();
  await expect(page.locator('.app-shell')).toHaveAttribute('data-theme', 'dark');
  await expect.poll(() => page.locator('.app-shell').evaluate((element) => getComputedStyle(element).backgroundColor)).toBe('rgb(8, 25, 35)');
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  await page.reload();
  await expect(page.locator('.app-shell')).toHaveAttribute('data-theme', 'dark');
  // Manual dark → light, then back to auto: auto follows the system live.
  await toggle.click();
  await expect(page.locator('.app-shell')).toHaveAttribute('data-theme', 'light');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-label', /auto mode/);
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(page.locator('.app-shell')).toHaveAttribute('data-theme', 'dark');
  await page.emulateMedia({ colorScheme: 'light' });
  await expect(page.locator('.app-shell')).toHaveAttribute('data-theme', 'light');
});

test('moves a task by dragging it from the card body', async ({ page }) => {
  await page.goto('/');
  const card = page.locator('[data-testid="kanban-column"]').nth(0).locator('[data-testid="task-card"]').first();
  await expect(card).toBeVisible();
  const taskId = await card.getAttribute('data-task-id');
  const title = card.locator('[data-testid="task-card-title"]');
  const source = await title.boundingBox();
  const destination = await page.locator('[data-testid="kanban-column"]').nth(2).boundingBox();
  await page.mouse.move(source.x + source.width / 2, source.y + source.height / 2);
  await page.mouse.down();
  await page.mouse.move(destination.x + destination.width / 2, destination.y + 100, { steps: 12 });
  await page.mouse.up();
  const movedCard = page.locator(`[data-testid="kanban-column"] [data-task-id="${taskId}"]`);
  await expect(movedCard.locator('.task-status-dropdown')).toHaveValue('In Progress');
});

test('closes a modal when clicking outside of it', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('add-task-button').click();
  await expect(page.getByTestId('task-form-modal')).toBeVisible();
  // Click the backdrop near the top-left corner, away from the centered modal.
  await page.mouse.click(10, 10);
  await expect(page.getByTestId('task-form-modal')).toBeHidden();
});

test('closes a modal when pressing Escape', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('add-task-button').click();
  await expect(page.getByTestId('task-form-modal')).toBeVisible();
  // Focus stays on the opener button in the header (modals do not autofocus),
  // so this verifies the document-level Escape listener, not a bubbling handler.
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('task-form-modal')).toBeHidden();
});

test('shows dropdown panels as mobile bottom sheets', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await page.getByTestId('notification-bell').click();
  const panel = page.locator('.notification-panel');
  await expect(panel).toBeVisible();
  const box = await panel.boundingBox();
  const viewport = page.viewportSize();
  // Bottom sheet: pinned near the bottom edge, spanning nearly the full width.
  expect(box.y + box.height).toBeGreaterThan(viewport.height - 40);
  expect(box.width).toBeGreaterThan(viewport.width - 40);
});

test('keeps the header on a single row at laptop width', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/');
  const header = await page.locator('.app-header').boundingBox();
  const brand = await page.locator('.brand').boundingBox();
  const actions = await page.locator('.header-actions').boundingBox();
  // One row = brand/actions overlap vertically instead of stacking on separate
  // lines. The desktop nav (≥1024px) is intentionally taller than the old
  // compact 64px header, so bound the height from both sides.
  expect(header.height).toBeGreaterThan(72);
  expect(header.height).toBeLessThan(96);
  expect(brand.y).toBeLessThan(actions.y + actions.height);
  expect(actions.y).toBeLessThan(brand.y + brand.height);
});

test('toolbar progress chip and status strip summarize the board', async ({ page }) => {
  await page.goto('/');
  await page.waitForSelector('[data-testid="task-card"]');

  // The completion chip in the board toolbar must match the status dropdowns
  // rendered on the cards (both derive from the same filtered view).
  const statuses = await page.$$eval('[data-testid="task-card"] .task-status-dropdown', (dropdowns) => dropdowns.map((dropdown) => dropdown.value));
  const done = statuses.filter((status) => status === 'Done Complete').length;
  await expect(page.getByTestId('board-progress')).toHaveText(`${Math.round((done / statuses.length) * 100)}% done`);

  // Seeding one overdue task must raise the counter by exactly one, whatever
  // else lives in the shared e2e workspace (delta, not an absolute count).
  const overdueBefore = Number(await page.getByTestId('status-strip-overdue').innerText());
  await page.evaluate(async () => {
    const base = 'http://localhost:5002';
    const session = await (await fetch(`${base}/api/auth/me`, { credentials: 'include' })).json();
    const yesterday = new Date();
    yesterday.setDate(yesterday.getDate() - 1);
    const dueDate = `${yesterday.getFullYear()}-${String(yesterday.getMonth() + 1).padStart(2, '0')}-${String(yesterday.getDate()).padStart(2, '0')}`;
    await fetch(`${base}/api/tasks`, {
      method: 'POST', credentials: 'include',
      headers: { 'Content-Type': 'application/json', 'X-Workspace-ID': String(session.activeWorkspaceId) },
      body: JSON.stringify({ title: 'Playwright Overdue Task', description: 'Seeded for the overdue counter', status: 'Backlog', priority: 'Medium', dueDate }),
    });
  });
  await page.reload();
  await page.waitForSelector('[data-testid="task-board"]');
  await expect(page.getByTestId('status-strip-overdue')).toHaveText(String(overdueBefore + 1));

  // Cleanup: remove every seeded overdue task so reruns stay deterministic.
  await page.evaluate(async () => {
    const base = 'http://localhost:5002';
    const session = await (await fetch(`${base}/api/auth/me`, { credentials: 'include' })).json();
    const headers = { 'X-Workspace-ID': String(session.activeWorkspaceId) };
    const tasks = await (await fetch(`${base}/api/tasks?limit=200`, { credentials: 'include', headers })).json();
    for (const task of tasks.items || []) {
      if (task.title === 'Playwright Overdue Task') {
        await fetch(`${base}/api/tasks/${task.id}`, { method: 'DELETE', credentials: 'include', headers });
      }
    }
  });
});

test('moves a task with a touch long-press drag (mobile)', async ({ page }) => {
  await page.goto('/');
  const card = page.locator('[data-testid="kanban-column"]').nth(0).locator('[data-testid="task-card"]').first();
  await expect(card).toBeVisible();
  const taskId = await card.getAttribute('data-task-id');
  await page.evaluate(async (id) => {
    const el = document.querySelector(`[data-task-id="${id}"]`);
    const rect = el.getBoundingClientRect();
    const startX = rect.left + rect.width / 2;
    const startY = rect.top + 18;
    const destination = document.querySelectorAll('[data-testid="kanban-column"]')[2].getBoundingClientRect();
    const endX = destination.left + destination.width / 2;
    const endY = destination.top + 80;
    const fire = (type, x, y) => el.dispatchEvent(new PointerEvent(type, {
      bubbles: true, cancelable: true, pointerId: 99, pointerType: 'touch', isPrimary: true, button: 0, clientX: x, clientY: y,
    }));
    fire('pointerdown', startX, startY);
    await new Promise((resolve) => setTimeout(resolve, 400)); // hold past the long-press threshold
    for (let step = 1; step <= 8; step += 1) {
      fire('pointermove', startX + ((endX - startX) * step) / 8, startY + ((endY - startY) * step) / 8);
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    fire('pointerup', endX, endY);
  }, taskId);
  const movedCard = page.locator(`[data-testid="kanban-column"] [data-task-id="${taskId}"]`);
  await expect(movedCard.locator('.task-status-dropdown')).toHaveValue('In Progress');
});

test('stacks the board cleanly on mobile', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await page.waitForSelector('[data-testid="kanban-column"]');
  const layout = await page.evaluate(() => ({
    viewportWidth: document.documentElement.clientWidth,
    pageWidth: document.documentElement.scrollWidth,
    columns: [...document.querySelectorAll('[data-testid="kanban-column"]')].slice(0, 2).map((column) => {
      const rect = column.getBoundingClientRect();
      return { left: rect.left, top: rect.top, width: rect.width };
    }),
  }));
  expect(layout.pageWidth).toBeLessThanOrEqual(layout.viewportWidth);
  expect(layout.columns[1].top).toBeGreaterThan(layout.columns[0].top);
  expect(layout.columns[0].width).toBeGreaterThan(320);
});
