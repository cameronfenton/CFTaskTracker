import { test, expect } from '@playwright/test';
import os from 'node:os';
import { join } from 'node:path';

const testAccount = { name: 'CFTaskTracker Test', email: 'cftasktracker.e2e@example.test', password: 'CFTaskTracker-E2E-Pass-2026!' };
const SPRINT_NAME = 'Burndown E2E Sprint';
const TASK_PREFIX = 'Burndown E2E Task';
const SPRINT_DAYS = 7; // today through today + 6, inclusive

// Sprint dates must be UTC dates: task_activity.created_at is written by
// Postgres as a UTC timestamp string (migration 0001) and the burndown SQL
// buckets completions by substr(created_at, 1, 10). Deriving "today" from the
// local clock drifts from the UTC date after ~19:00 in UTC-5, which used to
// push same-day completions onto sprint day 2 and fail the day-0 assertion.
const fmtUtcDate = (date) => date.toISOString().slice(0, 10);

// Signs in, clears leftovers from previous runs, and seeds a 7-day sprint with
// 4 tasks where 2 complete today through a real Backlog → Done Complete PUT
// (so the activity history records the transition the burndown counts).
async function prepareWorkspace(page) {
  await page.goto('/');
  const today = fmtUtcDate(new Date());
  const endsOn = fmtUtcDate(new Date(Date.now() + (SPRINT_DAYS - 1) * 86400000));
  return page.evaluate(async ({ account, sprintName, taskPrefix, startsOn, endsOn, days }) => {
    const base = 'http://localhost:5002';
    const send = (path, body, workspaceId, method = 'POST') => fetch(`${base}${path}`, {
      method,
      credentials: 'include',
      headers: { 'Content-Type': 'application/json', ...(workspaceId ? { 'X-Workspace-ID': String(workspaceId) } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    let response = await send('/api/auth/login', { email: account.email, password: account.password });
    if (response.status === 401) response = await send('/api/auth/register', account);
    if (!response.ok) throw new Error(`Could not prepare the test account (${response.status}).`);
    const session = await response.json();
    const workspaceId = session.activeWorkspaceId;

    // Tasks first: deleting a sprint keeps its tasks (sprint_id → NULL).
    const tasksResponse = await fetch(`${base}/api/tasks?limit=200`, { credentials: 'include', headers: { 'X-Workspace-ID': String(workspaceId) } });
    const tasks = await tasksResponse.json();
    for (const task of tasks.items || []) {
      if (task.title.startsWith(taskPrefix)) await send(`/api/tasks/${task.id}`, null, workspaceId, 'DELETE');
    }
    const sprintsResponse = await fetch(`${base}/api/sprints`, { credentials: 'include', headers: { 'X-Workspace-ID': String(workspaceId) } });
    const sprints = await sprintsResponse.json();
    for (const sprint of Array.isArray(sprints) ? sprints : []) {
      if (sprint.name === sprintName) await send(`/api/sprints/${sprint.id}`, null, workspaceId, 'DELETE');
    }

    const created = await send('/api/sprints', { name: sprintName, goal: 'E2E burndown verification', startsOn, endsOn }, workspaceId);
    if (!created.ok) throw new Error(`Could not seed the sprint (${created.status}).`);
    const sprint = await created.json();

    const taskIds = [];
    for (let index = 1; index <= 4; index += 1) {
      const taskResponse = await send('/api/tasks', { title: `${taskPrefix} ${index}`, description: 'Seeded for burndown checks', status: 'Backlog', priority: 'Medium', sprintId: sprint.id }, workspaceId);
      if (!taskResponse.ok) throw new Error(`Could not seed task ${index} (${taskResponse.status}).`);
      const task = await taskResponse.json();
      taskIds.push(task.id);
    }
    // Complete the first two through a status update so the burndown sees a
    // "→ Done Complete" activity transition dated today.
    for (const taskId of taskIds.slice(0, 2)) {
      const updated = await send(`/api/tasks/${taskId}`, { status: 'Done Complete' }, workspaceId, 'PUT');
      if (!updated.ok) throw new Error(`Could not complete task ${taskId} (${updated.status}).`);
    }
    return { workspaceId, sprintId: sprint.id, taskIds, startsOn, endsOn, days };
  }, { account: testAccount, sprintName: SPRINT_NAME, taskPrefix: TASK_PREFIX, startsOn: today, endsOn, days: SPRINT_DAYS });
}

test('renders the sprint burndown chart, tooltip, and board sprint filter', async ({ page }) => {
  test.setTimeout(180000);

  const consoleErrors = [];
  page.on('console', (message) => {
    if (message.type() === 'error' && !/Failed to load resource|favicon/i.test(message.text())) consoleErrors.push(message.text());
  });
  page.on('pageerror', (error) => consoleErrors.push(String(error)));

  const seed = await prepareWorkspace(page);

  try {
    // Fresh mount so the app loads the seeded sprint into its state.
    await page.goto('/');
    await page.waitForSelector('[data-testid="task-board"]');
    await page.getByTestId('sprints-button').click();
    await page.waitForSelector('[data-testid="sprint-modal"]');
    await page.getByTestId(`sprint-select-${seed.sprintId}`).click();

    const chart = page.locator('[data-testid="burndown-chart"]');
    await expect(chart).toBeVisible();
    await expect(page.locator('.burndown-empty')).toHaveCount(0);

    // Ground truth from the API the chart itself consumes.
    const burndown = await page.evaluate(async ({ sprintId, workspaceId }) => {
      const response = await fetch(`http://localhost:5002/api/sprints/${sprintId}/burndown`, { credentials: 'include', headers: { 'X-Workspace-ID': String(workspaceId) } });
      if (!response.ok) throw new Error(`burndown fetch failed (${response.status})`);
      return response.json();
    }, { sprintId: seed.sprintId, workspaceId: seed.workspaceId });

    expect(burndown.scope).toBe(4);
    expect(burndown.days).toHaveLength(SPRINT_DAYS);
    expect(burndown.days[0].remaining).toBe(2); // 2 of 4 completed today
    expect(burndown.days[SPRINT_DAYS - 1].remaining).toBe(2);
    expect(burndown.days[0].ideal).toBe(4);
    expect(burndown.days[SPRINT_DAYS - 1].ideal).toBe(0);

    // SVG geometry: both series plot one point per sprint day.
    const svg = chart.locator('svg.burndown-svg');
    await expect(svg).toBeVisible();
    await expect(svg).toHaveAttribute('aria-label', /4 tasks in scope/);
    await expect(svg).toHaveAttribute('aria-label', /2 remaining on the last day/);
    const pointCounts = await svg.evaluate((element) => ({
      remaining: element.querySelector('.burndown-remaining-line')?.getAttribute('points').split(' ').length,
      ideal: element.querySelector('.burndown-ideal-line')?.getAttribute('points').split(' ').length,
      area: (element.querySelector('.burndown-remaining-area')?.getAttribute('d') || '').startsWith('M'),
    }));
    expect(pointCounts.remaining).toBe(SPRINT_DAYS);
    expect(pointCounts.ideal).toBe(SPRINT_DAYS);
    expect(pointCounts.area).toBe(true);

    // Table view mirrors the API day-for-day.
    const tableRows = await chart.locator('.burndown-table-view tbody tr').evaluateAll((rows) => rows.map((row) => [...row.children].map((cell) => cell.textContent)));
    expect(tableRows).toHaveLength(SPRINT_DAYS);
    expect(tableRows[0]).toEqual([seed.startsOn, '2', '4']);
    expect(tableRows[SPRINT_DAYS - 1]).toEqual([seed.endsOn, '2', '0']);
    for (const [index, row] of tableRows.entries()) {
      expect(Number(row[1])).toBe(burndown.days[index].remaining);
      expect(Number(row[2])).toBe(burndown.days[index].ideal);
    }

    // Crosshair tooltip on hover.
    const box = await svg.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    const tooltip = chart.locator('.burndown-tooltip');
    await expect(tooltip).toBeVisible();
    await expect(tooltip).toContainText('Remaining: 2');

    const screenshotPath = join(os.tmpdir(), 'cftracker-burndown-check.png');
    await page.screenshot({ path: screenshotPath, fullPage: true });
    console.log(`Burndown screenshot saved to ${screenshotPath}`);

    // Board sprint filter shows exactly the four seeded tasks.
    await page.getByRole('button', { name: 'Close' }).click();
    await page.getByTestId('sprint-filter').selectOption({ label: SPRINT_NAME });
    const filteredCards = page.locator('[data-testid="task-card"]').filter({ hasText: TASK_PREFIX });
    await expect(filteredCards).toHaveCount(4);
    await expect(page.locator('[data-testid="task-card"]')).toHaveCount(4);
  } finally {
    // Best-effort cleanup; prepareWorkspace also clears leftovers from failures.
    await page.evaluate(async ({ taskIds, sprintId, workspaceId }) => {
      const send = (path, method) => fetch(`http://localhost:5002${path}`, { method, credentials: 'include', headers: { 'X-Workspace-ID': String(workspaceId) } });
      for (const taskId of taskIds) await send(`/api/tasks/${taskId}`, 'DELETE').catch(() => {});
      await send(`/api/sprints/${sprintId}`, 'DELETE').catch(() => {});
    }, { taskIds: seed.taskIds, sprintId: seed.sprintId, workspaceId: seed.workspaceId }).catch(() => {});
  }

  expect(consoleErrors).toEqual([]);
});