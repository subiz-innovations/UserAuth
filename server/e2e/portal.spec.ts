import { createServer, type Server } from 'node:http';
import { expect, test, type Page } from '@playwright/test';
import { PASSWORD } from '../test/env.js';
import { api, Authenticator, claims, prepared, type App } from '../test/helpers.js';

const SHOTS = process.env.SCREENSHOTS;
const shot = async (page: Page, name: string) => {
  if (!SHOTS) return;
  await page.waitForTimeout(500);
  await page.screenshot({ path: `${SHOTS}/${name}.png` });
};
const as = async (page: Page, who: 'super' | 'admin1' | 'admin2') => {
  const [name, value] = prepared(who).cookie.split('=') as [string, string];
  await page.context().clearCookies();
  await page.context().addCookies([{ name, value, url: 'http://localhost:3101' }]);
};
const signIn = async (page: Page, user: string) => {
  await page.getByLabel('Username').fill(user);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
};
const pick = async (page: Page, label: string, option: string) => {
  await page.getByRole('dialog').getByLabel(label).click();
  await page.locator('.ant-select-dropdown:visible').getByText(option, { exact: false }).first().click();
};

/** Stands in for a business system: it exchanges the one-time code from its own backend. */
let system: Server;
let charge: App;
const received: { url: string; claims: any }[] = [];
const problems: string[] = [];

test.beforeAll(async () => {
  system = createServer(async (req, res) => {
    const u = new URL(req.url!, 'http://localhost:3190');
    if (u.pathname !== '/sso') return void res.writeHead(404).end();
    const r = await api(charge, 'POST', '/auth/exchange', { code: u.searchParams.get('code') });
    if (r.status === 200) received.push({ url: req.url!, claims: claims(r.body.access_token) });
    res.writeHead(200, { 'content-type': 'text/html' }).end(r.status === 200 ? `<h1>Welcome to Charge, ${claims(r.body.access_token).name}</h1>` : '<h1>Refused</h1>');
  }).listen(3190);
});
test.afterAll(() => void system.close());
test.beforeEach(({ page }) => {
  problems.length = 0;
  page.on('console', (m) => {
    if (['error', 'warning'].includes(m.type()) && !/status of (400|401|403|409)/.test(m.text())) problems.push(m.text());
  });
  page.on('pageerror', (e) => problems.push(e.message));
});
test.afterEach(() => expect(problems, 'the browser console stays clean').toEqual([]));

test('the whole path: new system, role, approval, launch', async ({ page }) => {
  // a staff member signs in for the first time and has nothing yet
  await page.goto('/');
  await shot(page, '01-sign-in');
  await signIn(page, 'maker');
  await expect(page.getByText('You have no systems yet')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Users', exact: true })).toHaveCount(0);

  // an administrator registers the system and a role, without touching any code
  await as(page, 'admin1');
  await page.goto('/admin/branches');
  await page.getByRole('button', { name: 'Add branch' }).click();
  await page.getByRole('dialog').getByLabel('Code').fill('001');
  await page.getByRole('dialog').getByLabel('Name').fill('Head office');
  await page.getByRole('dialog').getByRole('button', { name: 'Add branch' }).click();
  await expect(page.getByRole('row', { name: /001 Head office/ })).toBeVisible();

  await page.goto('/admin/systems');
  await page.getByRole('button', { name: 'Add system' }).click();
  const d = page.getByRole('dialog');
  await d.getByLabel('Name').fill('Charge');
  await d.getByLabel('Code').fill('charge');
  await d.getByLabel('Launch address').fill('http://localhost:3190/sso');
  await d.getByLabel('Allowed redirect addresses').fill('http://localhost:3190/sso');
  await page.keyboard.press('Enter');
  await shot(page, '02-add-system');
  await d.getByRole('button', { name: 'Add system' }).click();
  await expect(page.getByText('The secret is shown only now')).toBeVisible();
  const values = await page.locator('.secret strong').allTextContents();
  charge = { id: '', code: 'charge', clientId: values[0]!, clientSecret: values[1]!, redirect: '', basic: `Basic ${Buffer.from(`${values[0]}:${values[1]}`).toString('base64')}` };
  await page.getByRole('button', { name: 'I stored the secret' }).click();
  await api(charge, 'PUT', '/app/permissions', { permissions: [{ code: 'charge.fee.create', description: 'Enter a fee' }, { code: 'charge.fee.approve', description: 'Approve a fee' }, { code: 'charge.fee.read' }] });
  await page.reload();
  await page.getByRole('row', { name: /MAKER/ }).getByRole('button', { name: 'Edit' }).click();
  await pick(page, 'Permissions', 'charge.fee.create');
  await page.keyboard.press('Escape');
  await page.getByRole('dialog').getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByRole('row', { name: /MAKER.*fee\.create/ })).toBeVisible();
  await shot(page, '03-system');

  // access for the staff member
  await page.goto('/admin/users');
  await page.getByRole('link', { name: /Maker Test/ }).click();
  await page.getByRole('button', { name: 'Give access to a system' }).click();
  await pick(page, 'System', 'Charge');
  await page.getByRole('button', { name: 'Give access', exact: true }).click();
  await page.getByRole('button', { name: 'Add a role' }).click();
  await pick(page, 'Role', 'MAKER');
  await page.getByRole('dialog').getByRole('button', { name: 'Add role' }).click();
  await expect(page.getByRole('row', { name: /MAKER/ })).toBeVisible();
  // an approver role goes to a second administrator
  await page.getByRole('button', { name: 'Add a role' }).click();
  await pick(page, 'Role', 'APPROVER');
  await page.getByRole('dialog').getByLabel('Reason').fill('Covers for the head of operations');
  await page.getByRole('dialog').getByRole('button', { name: 'Ask for approval' }).click();
  await expect(page.getByText('waiting for a second administrator')).toBeVisible();
  await shot(page, '04-user');
  await page.goto('/admin/approvals');
  await expect(page.getByRole('button', { name: 'Withdraw' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Approve' })).toHaveCount(0);

  await as(page, 'admin2');
  await page.goto('/admin/approvals');
  await shot(page, '05-approvals');
  await page.getByRole('button', { name: 'Approve' }).click();
  await page.locator('.ant-modal-confirm').getByRole('button', { name: 'Approve' }).click();
  await expect(page.getByText('Nothing is waiting for approval.')).toBeVisible();

  // the staff member opens Charge with one click, and no token shows in the address
  await page.context().clearCookies();
  await page.goto('/');
  await signIn(page, 'maker');
  await shot(page, '06-dashboard');
  await page.getByRole('button', { name: /Charge/ }).click();
  await expect(page.getByRole('heading', { name: 'Welcome to Charge, Maker Test' })).toBeVisible();
  expect(received[0]!.url).toMatch(/^\/sso\?code=[\w-]{43}$/);
  expect(received[0]!.claims.modules.charge.roles).toEqual(['APPROVER', 'MAKER']);
  await page.reload(); // the code in the address is spent
  await expect(page.getByRole('heading', { name: 'Refused' })).toBeVisible();

  // opening the system first: sign in, then land back in it
  await page.context().clearCookies();
  await page.goto(`/sso?client_id=${charge.clientId}&redirect_uri=${encodeURIComponent('http://localhost:3190/sso')}&state=xyz`);
  await expect(page.getByText('to continue to your system')).toBeVisible();
  await signIn(page, 'maker');
  await expect(page.getByRole('heading', { name: 'Welcome to Charge, Maker Test' })).toBeVisible();
  expect(page.url()).toContain('state=xyz');
});

test('authenticator enrolment', async ({ page }) => {
  const admin = prepared('admin1');
  await page.goto('/');
  await signIn(page, 'mfa1');
  await expect(page.getByRole('heading', { name: 'My systems' })).toBeVisible();
  const id = (await admin.admin('GET', '/users?search=mfa1')).body.rows[0].id;
  await admin.admin('POST', '/users/mfa', { userIds: [id], required: true });
  await page.goto('/');
  await signIn(page, 'mfa1');
  await page.getByRole('button', { name: 'Show the QR code' }).click();
  await expect(page.getByAltText('QR code')).toBeVisible();
  await shot(page, '07-enrol');
  const secret = (await page.locator('.qr strong').innerText()).replaceAll(' ', '');
  const auth = new Authenticator(secret);
  await page.getByLabel('Code').fill('000000');
  await page.getByRole('button', { name: 'Confirm code' }).click();
  await expect(page.getByText('That code is not correct')).toBeVisible();
  await page.getByLabel('Code').fill(await auth.code());
  await page.getByRole('button', { name: 'Confirm code' }).click();
  await expect(page.locator('.codes li')).toHaveCount(10);
  await expect(page.getByRole('button', { name: 'Continue' })).toBeDisabled();
  await shot(page, '08-recovery-codes');
  await page.getByLabel('I stored them somewhere safe').check();
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('heading', { name: 'My systems' })).toBeVisible();
  await page.getByRole('button', { name: 'Sign out' }).click();
  await signIn(page, 'mfa1');
  await page.getByLabel('Code').fill(await auth.code());
  await page.getByRole('button', { name: 'Confirm code' }).click();
  await expect(page.getByRole('heading', { name: 'My systems' })).toBeVisible();
});

test('every admin page opens, and branch settings show their effect first', async ({ page }) => {
  await as(page, 'admin1');
  await prepared('admin1').admin('POST', '/directory/sync');
  await page.waitForTimeout(2500);
  for (const [path, title] of [['', 'Overview'], ['/users', 'Users'], ['/sessions', 'Active sessions'], ['/systems', 'Systems and roles'], ['/branches', 'Branches'], ['/audit', 'Audit log'], ['/access', 'Access report'], ['/settings', 'Settings']] as const) {
    await page.goto(`/admin${path}`);
    await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible();
    await expect(page.locator('.ant-skeleton')).toHaveCount(0);
    await shot(page, `10-${title.replaceAll(' ', '-').toLowerCase()}`);
  }
  await page.getByRole('radio', { name: /Active Directory/ }).check();
  await page.getByLabel('AD attribute that holds the branch').fill('physicalDeliveryOfficeName');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Save settings' }).click();
  await expect(page.getByText(/matched to a branch/)).toBeVisible();
  await shot(page, '11-branch-preview');
  await page.getByRole('button', { name: 'Apply this change' }).click();
  await expect(page.getByText(/changed branch/).first()).toBeVisible();
});

test('works on a phone', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/login');
  await shot(page, '20-phone-sign-in');
  await as(page, 'admin1');
  await page.goto('/admin');
  await page.getByRole('button', { name: 'Open menu' }).click();
  await shot(page, '21-phone-menu');
  await page.getByRole('link', { name: 'Users', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Users', exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await shot(page, '22-phone-users');
});

