import { test, expect } from '@playwright/test';

const testAccount = { name: 'CFTaskTracker Test', email: 'cftasktracker.e2e@example.test', password: 'CFTaskTracker-E2E-Pass-2026!' };
const PREFIX = 'Playwright MyWork Task';

// Signs in, removes leftover MyWork fixtures, and seeds three tasks assigned to
// the test user: an open In Progress task, an overdue Backlog task (due date =
// yesterday, local time), and a just-finished Done Complete task. Returns the
// fixture ids so each test can scope its assertions to them.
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
    const tasksResponse = await fetch(`${base}/api/tasks?limit=200`, { credentials: 'include', headers: { 'X-Workspace-ID': String(workspaceId) } });
    const tasks = await tasksResponse.json();
    for (const task of tasks.items || []) {
      if (task.title.startsWith(prefix)) {
        await fetch(`${base}/api/tasks/${task.id}`, { method: 'DELETE', credentials: 'include', headers: { 'X-Workspace-ID': String(workspaceId) } });
      }
    }
    // Yesterday as a local YYYY-MM-DD string — the app's overdue test compares
    // date strings lexicographically against the local "today".
    const yesterday = new Date(Date.now() - 86_400_000);
    const dueDate = `${yesterday.getFullYear()}-${String(yesterday.getMonth() + 1).padStart(2, '0')}-${String(yesterday.getDate()).padStart(2, '0')}`;
    const create = async (title, extra) => {
      const created = await send('/api/tasks', { title: `${prefix} ${title}`, description: 'MyWork fixture', priority: 'Medium', assigneeId: userId, ...extra }, workspaceId);
      return (await created.json()).id;
    };
    return {
      dueDate,
      activeId: await create('Active', { status: 'In Progress', priority: 'High' }),
      overdueId: await create('Overdue', { status: 'Backlog', priority: 'Urgent', dueDate }),
      doneId: await create('Done', { status: 'Done Complete' }),
    };
  }, { account: testAccount, prefix: PREFIX });
  await page.goto('/');
  await page.waitForSelector('[data-testid="task-board"]');
  return fixtures;
}

const rowIn = (page, sectionTestId, taskId) => page.locator(`[data-testid="${sectionTestId}"] [data-testid="mywork-task-row"][data-task-id="${taskId}"]`);

test('switches to My Work, hides board tools, and remembers the view', async ({ page }) => {
  await signInForTest(page);
  await page.locator('[data-testid="view-mywork-button"]').click();
  await expect(page.locator('[data-testid="my-work-view"]')).toBeVisible();
  await expect(page.locator('[data-testid="task-board"]')).toHaveCount(0);
  // Board-only toolbar controls are hidden in the My Work view.
  await expect(page.locator('[data-testid="task-search"]')).toHaveCount(0);
  await expect(page.locator('[data-testid="view-mywork-button"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('[data-testid="view-board-button"]')).toHaveAttribute('aria-pressed', 'false');

  // The choice persists across a reload (localStorage).
  await page.reload();
  await page.waitForSelector('[data-testid="my-work-view"]');

  await page.locator('[data-testid="view-board-button"]').click();
  await expect(page.locator('[data-testid="task-board"]')).toBeVisible();
  await expect(page.locator('[data-testid="task-search"]')).toBeVisible();
});

test('buckets assigned, overdue, and recently updated tasks', async ({ page }) => {
  const fixtures = await signInForTest(page);
  await page.locator('[data-testid="view-mywork-button"]').click();
  const assigned = page.locator('[data-testid="mywork-section-assigned"]');
  const overdue = page.locator('[data-testid="mywork-section-overdue"]');

  // "Assigned to me" holds the open tasks (urgency order: the Urgent overdue
  // task sorts ahead of the High in-progress one); the finished task does not.
  await expect(rowIn(page, 'mywork-section-assigned', fixtures.activeId)).toBeVisible();
  await expect(rowIn(page, 'mywork-section-assigned', fixtures.overdueId)).toBeVisible();
  await expect(rowIn(page, 'mywork-section-assigned', fixtures.doneId)).toHaveCount(0);
  await expect(assigned.locator('[data-testid="mywork-task-row"]').nth(0)).toHaveAttribute('data-task-id', String(fixtures.overdueId));

  // The overdue bucket flags yesterday's due date.
  await expect(rowIn(page, 'mywork-section-overdue', fixtures.overdueId)).toContainText('1d overdue');

  // "Recently updated" includes the finished task and shows a relative time.
  await expect(rowIn(page, 'mywork-section-recent', fixtures.doneId)).toBeVisible();
  await expect(rowIn(page, 'mywork-section-recent', fixtures.doneId).locator('[data-testid="mywork-row-time"]')).toHaveText(/(just now|\d+m ago|\d+h ago|\d+d ago)/);

  // Tiles and count chips agree with the rows actually rendered (the shared
  // workspace may hold other tasks assigned to this user, so assert
  // self-consistency rather than exact global counts).
  const assignedCount = await assigned.locator('[data-testid="mywork-task-row"]').count();
  const overdueCount = await overdue.locator('[data-testid="mywork-task-row"]').count();
  await expect(page.locator('[data-testid="mywork-section-assigned-count"]')).toHaveText(String(assignedCount));
  await expect(page.locator('[data-testid="mywork-tile-open"]')).toHaveText(String(assignedCount));
  await expect(page.locator('[data-testid="mywork-section-overdue-count"]')).toHaveText(String(overdueCount));
  await expect(page.locator('[data-testid="mywork-tile-overdue"]')).toHaveText(String(overdueCount));
  await expect(page.locator('.mywork-tile').nth(2)).toHaveClass(/is-alert/);
  await expect(page.locator('[data-testid="mywork-tile-progress"]')).not.toHaveText('0');
});

test('opens the task hub from a My Work row', async ({ page }) => {
  const fixtures = await signInForTest(page);
  await page.locator('[data-testid="view-mywork-button"]').click();
  await rowIn(page, 'mywork-section-overdue', fixtures.overdueId).click();
  await expect(page.locator('[data-testid="task-details-modal"]')).toBeVisible();
  await expect(page.locator('[data-testid="task-hub-title"]')).toHaveValue(`${PREFIX} Overdue`);
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-testid="task-details-modal"]')).toHaveCount(0);
});