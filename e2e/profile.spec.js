import { test, expect } from '@playwright/test';
import { readdir } from 'node:fs/promises';

// The suite owns the avatar directory for its duration: anything that appears
// and is still there at the end is a file the API failed to clean up.
const AVATARS_DIR = 'avatars';
const listAvatars = () => readdir(AVATARS_DIR).catch(() => []);
let avatarsBefore = new Set();

test.beforeAll(async () => { avatarsBefore = new Set(await listAvatars()); });
test.afterAll(async () => {
  const leaked = (await listAvatars()).filter((file) => !avatarsBefore.has(file));
  expect(leaked, `avatar files leaked by the profile suite: ${leaked.join(', ')}`).toEqual([]);
});

// Runs as its own suite: e2e/layout.spec.js already spends the whole in-memory
// login budget (12 attempts / 15 min / IP), so restart the API between the two
// suites to keep both green.
const testAccount = { name: 'CFTaskTracker Test', email: 'cftasktracker.e2e@example.test', password: 'CFTaskTracker-E2E-Pass-2026!' };

async function signInForTest(page) {
  await page.goto('/');
  await page.evaluate(async (account) => {
    const base = 'http://localhost:5002';
    const send = (path, body) => fetch(`${base}${path}`, {
      method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    let response = await send('/api/auth/login', { email: account.email, password: account.password });
    if (response.status === 401) response = await send('/api/auth/register', account);
    if (!response.ok) throw new Error(`Could not prepare the test account (${response.status}).`);
  }, testAccount);
  await page.goto('/');
  await page.waitForSelector('[data-testid="task-board"]');
}

// Restores the shared account after every test: display name back to the
// constant, bio/links cleared, and any photo deleted so the next run starts from
// the initials fallback and leaves no file behind on disk. The cleanup fails
// loudly — a swallowed error here silently leaks avatar files into avatars/.
async function resetProfile(page) {
  await page.evaluate(async (account) => {
    const base = 'http://localhost:5002';
    // 404 is the "no photo to remove" answer, which is a clean state.
    const removed = await fetch(`${base}/api/me/avatar`, { method: 'DELETE', credentials: 'include' });
    if (!removed.ok && removed.status !== 404) throw new Error(`Avatar cleanup failed (${removed.status}).`);
    const saved = await fetch(`${base}/api/me/profile`, {
      method: 'PUT', credentials: 'include', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: account.name, bio: '', links: [] }),
    });
    if (!saved.ok) throw new Error(`Profile cleanup failed (${saved.status}).`);
  }, testAccount);
}

// Two real 1×1 PNGs (red and blue). The API only sniffs magic bytes, but the
// browser still has to decode the image for the <img> to render instead of
// falling back to the initial.
const PNG_RED = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC';
const PNG_BLUE = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYPgPAAEDAQAIicLsAAAAAElFTkSuQmCC';
const pngFile = (base64) => ({ name: 'avatar.png', mimeType: 'image/png', buffer: Buffer.from(base64, 'base64') });

test.beforeEach(async ({ page }) => signInForTest(page));
test.afterEach(async ({ page }) => resetProfile(page));

test('edits the display name, bio, and social links from the header chip', async ({ page }) => {
  const chip = page.getByTestId('user-chip');
  await expect(chip).toBeVisible();
  await chip.click();

  const modal = page.getByTestId('profile-modal');
  await expect(modal).toBeVisible();
  await expect(page.getByTestId('profile-name-input')).toHaveValue(testAccount.name);
  await expect(page.getByTestId('profile-bio-count')).toHaveText('0/500');

  // The link URL input is type="url", so the browser rejects a scheme-less URL
  // before the form ever submits — ProfileModal's own message (which mirrors
  // backend/src/profiles.rs) is the backstop for API clients, not this path.
  const urlInput = page.getByTestId('profile-link-url-0');
  await page.getByTestId('profile-link-add').click();
  await urlInput.fill('example.com/no-scheme');
  await page.getByTestId('profile-save').click();
  expect(await urlInput.evaluate((element) => element.checkValidity())).toBe(false);
  await expect(page.getByTestId('profile-saved')).toHaveCount(0);

  await urlInput.fill('https://github.com/cftasktracker-e2e');
  // "Add link" auto-picks the first unused platform (website); choose github so
  // the reopen assertion below proves the select round-trips too.
  await page.getByTestId('profile-link-platform-0').selectOption('github');
  await page.getByTestId('profile-name-input').fill('CFTaskTracker E2E Edited');
  await page.getByTestId('profile-bio-input').fill('Verified by the profile e2e spec.');
  await expect(page.getByTestId('profile-bio-count')).toHaveText('33/500');
  await page.getByTestId('profile-save').click();

  await expect(page.getByTestId('profile-saved')).toBeVisible();
  // The saved profile feeds back into App state, so the header chip updates
  // without a reload.
  await expect(page.locator('.user-chip .user-name')).toHaveText('CFTaskTracker E2E Edited');

  // Reopening shows the persisted values, and Escape dismisses the modal
  // (ModalBackdrop owns the document-level keydown listener).
  await page.getByTestId('profile-close').click();
  await chip.click();
  await expect(page.getByTestId('profile-name-input')).toHaveValue('CFTaskTracker E2E Edited');
  await expect(page.getByTestId('profile-bio-input')).toHaveValue('Verified by the profile e2e spec.');
  await expect(page.getByTestId('profile-link-platform-0')).toHaveValue('github');
  await page.keyboard.press('Escape');
  await expect(modal).toBeHidden();
});

test('uploads, replaces, and removes the profile photo', async ({ page }) => {
  const initial = testAccount.name.slice(0, 1).toUpperCase();
  const chipAvatar = page.locator('.user-chip .user-avatar');
  await expect(chipAvatar).toHaveText(initial);

  await page.getByTestId('user-chip').click();
  await expect(page.getByTestId('profile-modal')).toBeVisible();

  // The file input is visually hidden; drive it through the file chooser that
  // the "Upload photo" button opens.
  const upload = async (base64) => {
    const [chooser] = await Promise.all([
      page.waitForEvent('filechooser'),
      page.getByTestId('profile-avatar-upload').click(),
    ]);
    await chooser.setFiles(pngFile(base64));
  };

  await upload(PNG_RED);
  await expect(page.getByTestId('profile-avatar-remove')).toBeVisible();
  await expect(page.getByTestId('profile-avatar-upload')).toHaveText('Replace photo');

  // The URL is stable and the server caches it for an hour, so every mutation
  // bumps the ?v= nonce — the header chip must render the new one and the image
  // must actually decode.
  const headerImg = page.locator('.user-chip .user-avatar img');
  await expect(headerImg).toBeVisible();
  await expect(headerImg).toHaveAttribute('src', /\/api\/users\/\d+\/avatar\?v=\d+/);
  const nonce = async () => Number((await headerImg.getAttribute('src')).match(/\?v=(\d+)/)[1]);
  const decoded = async () => headerImg.evaluate((img) => img.naturalWidth);
  const first = await nonce();
  await expect.poll(decoded, { timeout: 10_000 }).toBeGreaterThan(0);

  await upload(PNG_BLUE);
  // The upload resolves before React re-renders the new ?v= src, so poll.
  await expect.poll(nonce, { timeout: 10_000 }).toBeGreaterThan(first);
  await expect.poll(decoded, { timeout: 10_000 }).toBeGreaterThan(0);

  await page.getByTestId('profile-avatar-remove').click();
  await expect(page.getByTestId('profile-avatar-remove')).toHaveCount(0);
  await expect(chipAvatar).toHaveText(initial);
});

test('opens the read-only viewer from a task card assignee chip', async ({ page }) => {
  // Seed a task assigned to the test account so the card footer renders the
  // assignee button, then click it on the board.
  const seeded = await page.evaluate(async (account) => {
    const base = 'http://localhost:5002';
    const login = await fetch(`${base}/api/auth/login`, {
      method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: account.email, password: account.password }),
    });
    const session = await login.json();
    const me = await (await fetch(`${base}/api/auth/me`, { credentials: 'include' })).json();
    const created = await fetch(`${base}/api/tasks`, {
      method: 'POST', credentials: 'include',
      headers: { 'Content-Type': 'application/json', 'X-Workspace-ID': String(session.activeWorkspaceId) },
      body: JSON.stringify({ title: 'Profile Viewer Assignee E2E Task', status: 'Backlog', priority: 'Medium', assigneeId: me.user.id }),
    });
    if (!created.ok) throw new Error(`Could not seed the assignee task (${created.status}).`);
    const task = await created.json();
    return { taskId: task.id, workspaceId: session.activeWorkspaceId };
  }, testAccount);

  try {
    // Fresh mount so the board state includes the seeded task.
    await page.goto('/');
    await page.waitForSelector('[data-testid="task-board"]');
    const card = page.locator(`[data-testid="task-card"][data-task-id="${seeded.taskId}"]`);
    await expect(card).toBeVisible();
    await card.getByTestId('task-card-assignee-button').click();

    const viewer = page.getByTestId('profile-viewer');
    await expect(viewer).toBeVisible();
    await expect(viewer.locator('#profile-viewer-title')).toHaveText(testAccount.name);
    // Clicking the chip must NOT also open the task hub underneath.
    await expect(page.locator('.task-hub-fields')).toHaveCount(0);
  } finally {
    await page.evaluate(async ({ taskId, workspaceId }) => {
      await fetch(`http://localhost:5002/api/tasks/${taskId}`, {
        method: 'DELETE', credentials: 'include', headers: { 'X-Workspace-ID': String(workspaceId) },
      }).catch(() => {});
    }, seeded).catch(() => {});
  }
});

test('opens the read-only profile viewer over the People dialog and Escape closes only the top modal', async ({ page }) => {
  // The member row doubles as a button now: clicking it stacks the read-only
  // viewer over the People dialog.
  await page.locator('.team-button').click();
  const peopleModal = page.locator('.workspace-modal');
  await expect(peopleModal).toBeVisible();

  const ownRow = page.locator('.member-row').filter({ hasText: testAccount.email }).first();
  await expect(ownRow).toBeVisible();
  await ownRow.locator('.member-identity-button').click();

  const viewer = page.getByTestId('profile-viewer');
  await expect(viewer).toBeVisible();
  // The viewer fetches GET /api/users/{id}/profile; the reset above cleared
  // bio/links, so it shows the empty-state copy.
  await expect(page.getByTestId('profile-viewer-bio')).toHaveText('No bio yet.');
  await expect(page.getByTestId('profile-viewer-links')).toHaveText('No links yet.');

  // Escape belongs to the top of the stack: the viewer closes, the People
  // dialog underneath stays open.
  await page.keyboard.press('Escape');
  await expect(viewer).toBeHidden();
  await expect(peopleModal).toBeVisible();

  // Reopen and dismiss with the close button instead.
  await ownRow.locator('.member-identity-button').click();
  await expect(viewer).toBeVisible();
  await page.getByTestId('profile-viewer-close').click();
  await expect(viewer).toBeHidden();
  await expect(peopleModal).toBeVisible();
});