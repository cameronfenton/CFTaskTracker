import { test, expect } from '@playwright/test';

const testAccount = { name: 'CFTaskTracker Test', email: 'cftasktracker.e2e@example.test', password: 'CFTaskTracker-E2E-Pass-2026!' };
const ORDER_PREFIX = 'Playwright Order Task';

// Tall viewport: the Backlog column grows past the default 720px viewport, and
// drag targets below the fold never receive pointer events.
test.use({ viewport: { width: 1280, height: 1600 } });

// Signs in, removes leftover ordering tasks, and seeds Zeta/Mid/Alpha into the
// Backlog in that insertion order (manual rank order = Zeta, Mid, Alpha;
// title-sorted order = Alpha, Mid, Zeta — the difference is what the tests use).
async function signInForTest(page) {
  await page.goto('/');
  await page.evaluate(async ({ account, prefix }) => {
    const base = 'http://localhost:5002';
    const send = (path, body, workspaceId) => fetch(`${base}${path}`, {
      method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json', ...(workspaceId ? { 'X-Workspace-ID': String(workspaceId) } : {}) }, body: JSON.stringify(body),
    });
    let response = await send('/api/auth/login', { email: account.email, password: account.password });
    if (response.status === 401) response = await send('/api/auth/register', account);
    if (!response.ok) throw new Error(`Could not prepare the test account (${response.status}).`);
    const session = await response.json();
    const workspaceId = session.activeWorkspaceId;
    const headers = { 'X-Workspace-ID': String(workspaceId) };
    const tasksResponse = await fetch(`${base}/api/tasks?limit=200`, { credentials: 'include', headers });
    const tasks = await tasksResponse.json();
    for (const task of tasks.items || []) {
      // Remove this suite's fixtures AND the layout suite's leftover starter
      // tasks (it seeds one whenever the Backlog is empty and never cleans
      // them up) — both would break the exact Backlog contents asserted here.
      if (task.title.startsWith(prefix) || task.title.startsWith('E2E starter task')) {
        await fetch(`${base}/api/tasks/${task.id}`, { method: 'DELETE', credentials: 'include', headers });
      }
    }
    for (const title of ['Zeta', 'Mid', 'Alpha']) {
      await send('/api/tasks', { title: `${prefix} ${title}`, description: 'Ordering fixture', status: 'Backlog', priority: 'Medium' }, workspaceId);
    }
    // Reset WIP limits: an interrupted earlier run can leave one behind, and
    // the WIP/collapse tests assert exact chip text ("3", not "3 / 2"). The
    // endpoint only touches keys present in the payload (null clears a
    // column), so every status must be listed explicitly.
    const statuses = ['Backlog', 'Waiting for Development', 'In Progress', 'On Hold', 'Done Complete', 'Done Cancelled'];
    await fetch(`${base}/api/wip-limits`, {
      method: 'PUT', credentials: 'include', headers: { 'Content-Type': 'application/json', 'X-Workspace-ID': String(workspaceId) },
      body: JSON.stringify({ limits: Object.fromEntries(statuses.map((status) => [status, null])) }),
    });
  }, { account: testAccount, prefix: ORDER_PREFIX });
  await page.goto('/');
  await page.waitForSelector('[data-testid="task-board"]');
}

test.beforeEach(async ({ page }) => signInForTest(page));

// Relative order of the fixture cards within the Backlog column (a card moved
// out of Backlog by a test simply drops out of this list).
async function fixtureOrder(page) {
  const backlog = page.locator('[data-testid="kanban-column"]').nth(0);
  return backlog.evaluate((column, prefix) => {
    const order = [];
    column.querySelectorAll('[data-testid="task-card-title"]').forEach((title) => {
      const text = title.textContent.trim();
      for (const name of ['Zeta', 'Mid', 'Alpha']) {
        if (text === `${prefix} ${name}`) order.push(name);
      }
    });
    return order;
  }, ORDER_PREFIX);
}

async function dragCardTo(page, sourceCard, targetY, targetX) {
  const source = await sourceCard.locator('[data-testid="task-card-title"]').boundingBox();
  await page.mouse.move(source.x + source.width / 2, source.y + source.height / 2);
  await page.mouse.down();
  await page.mouse.move(targetX, targetY, { steps: 12 });
}

test('reorders cards within a column by dragging and persists the order', async ({ page }) => {
  const backlog = page.locator('[data-testid="kanban-column"]').nth(0);
  const zeta = backlog.locator('[data-testid="task-card"]').filter({ hasText: `${ORDER_PREFIX} Zeta` });
  const alpha = backlog.locator('[data-testid="task-card"]').filter({ hasText: `${ORDER_PREFIX} Alpha` });
  await expect(zeta).toBeVisible();
  expect(await fixtureOrder(page)).toEqual(['Zeta', 'Mid', 'Alpha']);

  // Drag Zeta to the end of the column (below Alpha's midpoint).
  const alphaBox = await alpha.boundingBox();
  const columnBox = await backlog.boundingBox();
  await dragCardTo(page, zeta, alphaBox.y + alphaBox.height - 4, columnBox.x + columnBox.width / 2);
  // While the drag is live, exactly one drop indicator marks the landing spot.
  await expect(page.locator('[data-testid="drop-indicator"]')).toHaveCount(1);
  await page.mouse.up();
  await expect(page.locator('[data-testid="drop-indicator"]')).toHaveCount(0);

  expect(await fixtureOrder(page)).toEqual(['Mid', 'Alpha', 'Zeta']);

  // The new order is persisted server-side (ranks renumbered for the column).
  // Poll: the board re-renders optimistically, so the PUT may still be in
  // flight when the drop lands.
  await expect.poll(async () => {
    const persisted = await page.evaluate(async (prefix) => {
      const base = 'http://localhost:5002';
      const session = await (await fetch(`${base}/api/auth/me`, { credentials: 'include' })).json();
      const tasks = await (await fetch(`${base}/api/tasks?limit=200`, { credentials: 'include', headers: { 'X-Workspace-ID': String(session.activeWorkspaceId) } })).json();
      return (tasks.items || [])
        .filter((task) => task.title.startsWith(prefix))
        .sort((a, b) => a.rank - b.rank || a.id - b.id)
        .map((task) => task.title.replace(`${prefix} `, ''));
    }, ORDER_PREFIX);
    return persisted.join(',');
  }, { timeout: 10_000 }).toBe('Mid,Alpha,Zeta');

  // ...and survives a reload.
  await page.reload();
  await page.waitForSelector('[data-testid="task-board"]');
  expect(await fixtureOrder(page)).toEqual(['Mid', 'Alpha', 'Zeta']);
});

test('cross-column drag moves the task and logs the status change', async ({ page }) => {
  const backlog = page.locator('[data-testid="kanban-column"]').nth(0);
  const zeta = backlog.locator('[data-testid="task-card"]').filter({ hasText: `${ORDER_PREFIX} Zeta` });
  const taskId = await zeta.getAttribute('data-task-id');
  const destination = await page.locator('[data-testid="kanban-column"]').nth(2).boundingBox();
  await dragCardTo(page, zeta, destination.y + 100, destination.x + destination.width / 2);
  await page.mouse.up();

  const movedCard = page.locator(`[data-testid="kanban-column"] [data-task-id="${taskId}"]`);
  await expect(movedCard.locator('.task-status-dropdown')).toHaveValue('In Progress');
  expect(await fixtureOrder(page)).toEqual(['Mid', 'Alpha']);

  // The move is recorded in the task activity feed. Poll: the board updates
  // optimistically, so the PUT may still be in flight when the drop lands.
  await expect.poll(async () => {
    const activity = await page.evaluate(async (id) => {
      const base = 'http://localhost:5002';
      const session = await (await fetch(`${base}/api/auth/me`, { credentials: 'include' })).json();
      const response = await fetch(`${base}/api/tasks/${id}/activity`, { credentials: 'include', headers: { 'X-Workspace-ID': String(session.activeWorkspaceId) } });
      const items = await response.json();
      return items[0]?.detail;
    }, taskId);
    return activity;
  }, { timeout: 10_000 }).toBe('status: Backlog → In Progress');
});

test('sorted views keep their sort order and ignore in-column drags', async ({ page }) => {
  // Switch to title sort: Alpha, Mid, Zeta.
  await page.locator('.sort-select').selectOption('title');
  expect(await fixtureOrder(page)).toEqual(['Alpha', 'Mid', 'Zeta']);

  // Dragging Alpha below Zeta in a sorted view must not reorder anything
  // (manual rank order is only honored in the default view).
  const backlog = page.locator('[data-testid="kanban-column"]').nth(0);
  const alpha = backlog.locator('[data-testid="task-card"]').filter({ hasText: `${ORDER_PREFIX} Alpha` });
  const zeta = backlog.locator('[data-testid="task-card"]').filter({ hasText: `${ORDER_PREFIX} Zeta` });
  const alphaBox = await alpha.boundingBox();
  const zetaBox = await zeta.boundingBox();
  const columnBox = await backlog.boundingBox();
  await dragCardTo(page, alpha, zetaBox.y + zetaBox.height - 4, columnBox.x + columnBox.width / 2);
  await expect(page.locator('[data-testid="drop-indicator"]')).toHaveCount(0);
  await page.mouse.up();
  expect(await fixtureOrder(page)).toEqual(['Alpha', 'Mid', 'Zeta']);

  // Back to the default view: the untouched manual order shows through.
  await page.locator('.sort-select').selectOption('none');
  expect(await fixtureOrder(page)).toEqual(['Zeta', 'Mid', 'Alpha']);
});

test('sets a WIP limit per column and warns when the column is over it', async ({ page }) => {
  const backlog = page.locator('[data-testid="kanban-column"]').nth(0);
  const chip = backlog.locator('[data-testid="column-count"]');
  // The fixture seeds Zeta/Mid/Alpha into the Backlog.
  await expect(chip).toHaveText('3');

  // Clicking the chip opens the inline editor; 2 makes the column over-limit.
  await chip.click();
  const input = backlog.locator('[data-testid="wip-limit-input"]');
  await input.fill('2');
  await input.press('Enter');
  await expect(chip).toHaveText('3 / 2');
  await expect(chip).toHaveClass(/is-over-limit/);

  // The limit persists across a reload.
  await page.reload();
  await page.waitForSelector('[data-testid="task-board"]');
  await expect(page.locator('[data-testid="kanban-column"]').nth(0).locator('[data-testid="column-count"]')).toHaveText('3 / 2');

  // Clearing it (empty draft) removes both the chip value and the warning, so
  // the shared test workspace is left as it was found.
  const freshChip = page.locator('[data-testid="kanban-column"]').nth(0).locator('[data-testid="column-count"]');
  await freshChip.click();
  const freshInput = page.locator('[data-testid="kanban-column"]').nth(0).locator('[data-testid="wip-limit-input"]');
  await freshInput.fill('');
  await freshInput.press('Enter');
  await expect(freshChip).toHaveText('3');
  await expect(freshChip).not.toHaveClass(/is-over-limit/);
});

test('moves cards with the keyboard: arrows rove focus and Ctrl+arrows move cards', async ({ page }) => {
  const cardFor = (name) => page.locator('[data-testid="task-card"]').filter({ hasText: `${ORDER_PREFIX} ${name}` });
  const announcer = page.locator('[data-testid="board-announcer"]');
  const focusedCardId = () => page.evaluate(() => document.activeElement?.getAttribute('data-task-id') ?? null);

  const zetaId = await cardFor('Zeta').getAttribute('data-task-id');
  const midId = await cardFor('Mid').getAttribute('data-task-id');
  await cardFor('Zeta').focus();
  expect(await focusedCardId()).toBe(zetaId);

  // Plain ArrowDown roves focus to the next card in the column.
  await page.keyboard.press('ArrowDown');
  await expect.poll(() => focusedCardId()).toBe(midId);

  // Ctrl+ArrowRight relocates the focused card to the neighbouring column...
  await page.keyboard.press('Control+ArrowRight');
  await expect(announcer).toContainText('moved to Waiting for Development');
  await expect(page.locator(`[data-testid="kanban-column"] [data-task-id="${midId}"] .task-status-dropdown`)).toHaveValue('Waiting for Development');
  expect(await fixtureOrder(page)).toEqual(['Zeta', 'Alpha']);
  // ...focus follows the card into its new column (poll: the refocus effect
  // runs after the optimistic reorder re-renders the board).
  await expect.poll(() => focusedCardId()).toBe(midId);

  // Ctrl+ArrowLeft moves it back, appended to the end of the column.
  await page.keyboard.press('Control+ArrowLeft');
  await expect(announcer).toContainText('moved to Backlog');
  expect(await fixtureOrder(page)).toEqual(['Zeta', 'Alpha', 'Mid']);

  // Ctrl+ArrowDown reorders within the column: Zeta swaps with its neighbour
  // Alpha (manual sort order is the default view).
  await cardFor('Zeta').focus();
  await page.keyboard.press('Control+ArrowDown');
  await expect(announcer).toContainText('moved down');
  expect(await fixtureOrder(page)).toEqual(['Alpha', 'Zeta', 'Mid']);

  // Sorted views refuse in-column moves (same rule as pointer drags).
  await page.locator('.sort-select').selectOption('title');
  await cardFor('Alpha').focus();
  await page.keyboard.press('Control+ArrowDown');
  await expect(announcer).toContainText('manual sort order');
  await page.locator('.sort-select').selectOption('none');

  // The reorder survives a reload (ranks renumbered server-side).
  await page.reload();
  await page.waitForSelector('[data-testid="task-board"]');
  expect(await fixtureOrder(page)).toEqual(['Alpha', 'Zeta', 'Mid']);
});

test('collapses a column into a strip and remembers the choice', async ({ page }) => {
  const firstColumn = () => page.locator('[data-testid="kanban-column"]').nth(0);
  const toggle = firstColumn().locator('[data-testid="column-collapse"]');
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');

  await toggle.click();
  await expect(firstColumn()).toHaveClass(/is-collapsed/);
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  // The task list is hidden while collapsed, but the chip keeps the count.
  await expect(firstColumn().locator('[data-testid="task-card"]')).toHaveCount(0);
  await expect(firstColumn().locator('[data-testid="column-count"]')).toHaveText('3');

  // Clicking the chip on a collapsed strip expands the column again.
  await firstColumn().locator('[data-testid="column-count"]').click();
  await expect(firstColumn()).not.toHaveClass(/is-collapsed/);
  await expect(firstColumn().locator('[data-testid="task-card"]')).toHaveCount(3);

  // The collapsed set persists across a reload (localStorage, per workspace).
  await toggle.click();
  await page.reload();
  await page.waitForSelector('[data-testid="task-board"]');
  await expect(page.locator('[data-testid="kanban-column"]').nth(0)).toHaveClass(/is-collapsed/);

  // Leave the shared workspace as it was found.
  await page.locator('[data-testid="column-collapse"]').first().click();
});
