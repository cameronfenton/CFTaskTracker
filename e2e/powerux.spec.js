import { test, expect } from '@playwright/test';

const testAccount = { name: 'CFTaskTracker Test', email: 'cftasktracker.e2e@example.test', password: 'CFTaskTracker-E2E-Pass-2026!' };
const PREFIX = 'Playwright PowerUX Task';

// Signs in, removes leftover PowerUX fixtures, and seeds four tasks: an open
// In Progress task (High, no due date), an overdue Backlog task (Urgent, due
// yesterday in local time), a finished Done Complete task, and a task that is
// both In Progress and overdue. The status-strip quick filters stack (AND), so
// the combined case needs a fixture that satisfies both. The distinct titles
// and priorities drive palette search and filter-chip assertions.
async function signInForTest(page) {
  await page.goto('/');
  const fixtures = await page.evaluate(async ({ account, prefix }) => {
    const base = 'http://localhost:5002';
    const send = (path, body, workspaceId) => fetch(`${base}${path}`, {
      method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json', ...(workspaceId ? { 'X-Workspace-ID': String(workspaceId) } : {}) }, body: JSON.stringify(body),
    });
    let response = await send('/api/auth/login', { email: account.email, password: account.password });
    if (response.status === 401) response = await send('/api/auth/register', account);
    if (!response.ok) throw new Error(`Could not prepare the test account (${response.status}).`);
    const session = await response.json();
    const workspaceId = session.activeWorkspaceId;
    const userId = session.user.id;
    const headers = { 'X-Workspace-ID': String(workspaceId) };
    const tasksResponse = await fetch(`${base}/api/tasks?limit=200`, { credentials: 'include', headers });
    const tasks = await tasksResponse.json();
    for (const task of tasks.items || []) {
      if (task.title.startsWith(prefix)) {
        await fetch(`${base}/api/tasks/${task.id}`, { method: 'DELETE', credentials: 'include', headers });
      }
    }
    // Yesterday as a local YYYY-MM-DD string — the app's overdue test compares
    // date strings lexicographically against the local "today".
    const yesterday = new Date(Date.now() - 86_400_000);
    const dueDate = `${yesterday.getFullYear()}-${String(yesterday.getMonth() + 1).padStart(2, '0')}-${String(yesterday.getDate()).padStart(2, '0')}`;
    const create = async (title, extra) => {
      const created = await send('/api/tasks', { title: `${prefix} ${title}`, description: 'Power UX fixture', priority: 'Medium', assigneeId: userId, ...extra }, workspaceId);
      return (await created.json()).id;
    };
    return {
      activeId: await create('Active', { status: 'In Progress', priority: 'High' }),
      overdueId: await create('Overdue', { status: 'Backlog', priority: 'Urgent', dueDate }),
      bothId: await create('Both', { status: 'In Progress', priority: 'High', dueDate }),
      doneId: await create('Done', { status: 'Done Complete' }),
    };
  }, { account: testAccount, prefix: PREFIX });
  await page.goto('/');
  await page.waitForSelector('[data-testid="task-board"]');
  return fixtures;
}

const card = (page, taskId) => page.locator(`[data-testid="task-card"][data-task-id="${taskId}"]`);
const statButton = (page, statTestId) => page.locator(`button.status-stat:has([data-testid="${statTestId}"])`);

test('command palette opens with Ctrl+K, runs commands, and finds tasks', async ({ page }) => {
  const fixtures = await signInForTest(page);
  await page.keyboard.press('Control+k');
  const palette = page.locator('[data-testid="command-palette"]');
  await expect(palette).toBeVisible();
  await expect(page.locator('[data-testid="command-palette-input"]')).toBeFocused();
  // An empty query lists every command and no tasks.
  await expect(page.locator('[data-testid="command-palette-item"]').first()).toBeVisible();
  expect(await page.locator('[data-testid="command-palette-item"]').count()).toBeGreaterThanOrEqual(8);
  await expect(page.locator('[data-testid="command-palette-task"]')).toHaveCount(0);

  // Typing narrows the list to the matching command; Enter runs it and closes.
  await page.locator('[data-testid="command-palette-input"]').fill('my work');
  await expect(page.locator('[data-testid="command-palette-item"]')).toHaveCount(1);
  await page.mouse.move(5, 5); // keep hover off the row so the keyboard stays authoritative
  await page.keyboard.press('Enter');
  await expect(palette).toHaveCount(0);
  await expect(page.locator('[data-testid="my-work-view"]')).toBeVisible();

  // Ctrl+K toggles the palette shut and open again; Escape closes it.
  await page.keyboard.press('Control+k');
  await expect(palette).toBeVisible();
  await page.keyboard.press('Control+k');
  await expect(palette).toHaveCount(0);
  await page.keyboard.press('Control+k');
  await page.keyboard.press('Escape');
  await expect(palette).toHaveCount(0);

  // A task-title query surfaces the task row; Enter opens the task hub.
  await page.keyboard.press('Control+k');
  await page.locator('[data-testid="command-palette-input"]').fill(`${PREFIX} Overdue`);
  await expect(page.locator('[data-testid="command-palette-item"]')).toHaveCount(0);
  const taskRow = page.locator('[data-testid="command-palette-task"]');
  await expect(taskRow).toHaveCount(1);
  await expect(taskRow).toContainText(`${PREFIX} Overdue`);
  await expect(taskRow).toHaveAttribute('data-active', 'true');
  await page.keyboard.press('Enter');
  await expect(palette).toHaveCount(0);
  await expect(page.locator('[data-testid="task-details-modal"]')).toBeVisible();
  await expect(page.locator('[data-testid="task-hub-title"]')).toHaveValue(`${PREFIX} Overdue`);
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-testid="task-details-modal"]')).toHaveCount(0);
  expect(fixtures.overdueId).toBeTruthy();
});

test('single-key shortcuts open the task form, help overlay, and focused search', async ({ page }) => {
  await signInForTest(page);
  // `c` opens the create-task form; Escape (ModalBackdrop's stack) closes it.
  await page.keyboard.press('c');
  await expect(page.locator('[data-testid="task-form-modal"]')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-testid="task-form-modal"]')).toHaveCount(0);

  // `?` opens the help overlay; the footer button opens it too.
  await page.keyboard.press('?');
  await expect(page.locator('[data-testid="shortcut-help"]')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-testid="shortcut-help"]')).toHaveCount(0);
  await page.locator('[data-testid="shortcut-help-button"]').click();
  await expect(page.locator('[data-testid="shortcut-help"]')).toBeVisible();
  await page.keyboard.press('Escape');

  // `/` jumps back to the board from My Work and focuses the search field.
  await page.locator('[data-testid="view-mywork-button"]').click();
  await page.keyboard.press('/');
  await expect(page.locator('[data-testid="task-board"]')).toBeVisible();
  await expect(page.locator('[data-testid="task-search"]')).toBeFocused();

  // Typing inside a text field suppresses the single-key shortcuts.
  const search = page.locator('[data-testid="task-search"]');
  await search.pressSequentially('cat');
  await expect(search).toHaveValue('cat');
  await expect(page.locator('[data-testid="task-form-modal"]')).toHaveCount(0);
  await expect(page.locator('[data-testid="shortcut-help"]')).toHaveCount(0);
  await search.fill('');
});

test('status-strip stats toggle quick filters that the board and chips reflect', async ({ page }) => {
  const fixtures = await signInForTest(page);
  const overdueButton = statButton(page, 'status-strip-overdue');
  const progressButton = statButton(page, 'status-strip-in-progress');
  const chips = page.locator('[data-testid="active-filter-chip"]');

  // Clicking the overdue stat filters the board to overdue tasks only.
  await overdueButton.click();
  await expect(overdueButton).toHaveAttribute('aria-pressed', 'true');
  await expect(chips).toHaveCount(1);
  await expect(chips.first()).toContainText('Overdue only');
  await expect(card(page, fixtures.overdueId)).toBeVisible();
  await expect(card(page, fixtures.activeId)).toHaveCount(0);

  // Clicking it again clears the filter and the chip row.
  await overdueButton.click();
  await expect(overdueButton).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('[data-testid="active-filters"]')).toHaveCount(0);
  await expect(card(page, fixtures.activeId)).toBeVisible();

  // Both toggles stack into two chips and narrow together (AND): only the
  // fixture that is In Progress *and* overdue survives. Clear all resets both.
  await overdueButton.click();
  await progressButton.click();
  await expect(chips).toHaveCount(2);
  await expect(progressButton).toHaveAttribute('aria-pressed', 'true');
  await expect(card(page, fixtures.bothId)).toBeVisible();
  await expect(card(page, fixtures.activeId)).toHaveCount(0);
  await expect(card(page, fixtures.overdueId)).toHaveCount(0);
  await page.locator('[data-testid="active-filters-clear"]').click();
  await expect(page.locator('[data-testid="active-filters"]')).toHaveCount(0);
  await expect(overdueButton).toHaveAttribute('aria-pressed', 'false');
  await expect(progressButton).toHaveAttribute('aria-pressed', 'false');
  await expect(card(page, fixtures.overdueId)).toBeVisible();
});

test('filter chips summarize toolbar filters, remove individually, and clear via the palette', async ({ page }) => {
  const fixtures = await signInForTest(page);
  const search = page.locator('[data-testid="task-search"]');
  const chips = page.locator('[data-testid="active-filter-chip"]');
  const highChip = page.locator('[data-testid="priority-filters"]').getByRole('button', { name: 'High', exact: true });

  // A search query plus a priority filter each produce a chip and narrow the
  // board (the High in-progress fixture survives; the Urgent overdue one does
  // not, and the search text matches all three fixtures' titles).
  await search.fill('PowerUX');
  await highChip.click();
  await expect(chips).toHaveCount(2);
  await expect(chips.nth(0)).toContainText('Search: PowerUX');
  await expect(chips.nth(1)).toContainText('Priority: High');
  await expect(card(page, fixtures.activeId)).toBeVisible();
  await expect(card(page, fixtures.overdueId)).toHaveCount(0);

  // The search chip's × clears the query only — the priority chip remains.
  await chips.filter({ hasText: 'Search:' }).locator('[data-testid="active-filter-chip-remove"]').click();
  await expect(search).toHaveValue('');
  await expect(chips).toHaveCount(1);
  await expect(chips.first()).toContainText('Priority: High');
  await expect(card(page, fixtures.overdueId)).toHaveCount(0);

  // With filters active the palette offers "Clear all filters"; Enter wipes
  // them and the board shows everything again.
  await page.keyboard.press('Control+k');
  await page.locator('[data-testid="command-palette-input"]').fill('clear');
  await expect(page.locator('[data-testid="command-palette-item"]')).toHaveCount(1);
  await page.keyboard.press('Enter');
  await expect(page.locator('[data-testid="active-filters"]')).toHaveCount(0);
  await expect(highChip).toHaveAttribute('aria-pressed', 'false');
  await expect(card(page, fixtures.overdueId)).toBeVisible();
});