// Walks through every process of the built demo the way a person would: npm run demo && npm run demo:check
import { chromium } from '@playwright/test';
import { fileURLToPath } from 'node:url';

const SHOTS = process.env.SCREENSHOTS;
const file = new URL('../dist-demo/userauth-process-demo.html', import.meta.url);
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });

async function open(viewport) {
  const page = await browser.newPage({ viewport });
  page.setDefaultTimeout(8000);
  const problems = [];
  page.on('pageerror', (e) => problems.push(e.message));
  page.on('console', (m) => ['error', 'warning'].includes(m.type()) && problems.push(m.text()));
  page.on('request', (r) => /^https?:/.test(r.url()) && problems.push(`network: ${r.url()}`));
  await page.goto(file.href);
  const shot = async (n) => { if (SHOTS) { await page.waitForTimeout(500); await page.screenshot({ path: `${SHOTS}/${n}.png` }); } };
  const button = (name, exact = false) => page.getByRole('button', { name, exact }).first();
  const dialog = page.getByRole('dialog');
  const next = async () => page.locator('.steps .now .primary').click();
  const u = {
    page, problems, shot, button, dialog, next,
    start: (t) => button(t).click(),
    step: async (n) => page.waitForFunction((n) => document.querySelectorAll('.steps .done').length === n, n),
    signIn: async () => { await button('Fill in', true).click(); await button('Sign in', true).click(); },
    code: async () => { await page.getByLabel('Code').waitFor(); await button('Type the code').click(); await button('Confirm code').click(); },
    action: async (name) => { await button('Actions').click(); await page.getByRole('menuitem', { name }).click(); },
    pick: async (label, option) => { await dialog.getByLabel(label).click(); await page.locator('.ant-select-dropdown:visible').getByText(option).first().click(); },
    reason: () => dialog.getByLabel('Reason').fill('Agreed with the head of operations'),
    ok: (name) => dialog.getByRole('button', { name, exact: true }).click(),
  };
  return u;
}
const WALKS = {
  async signin(u) {
    await u.shot('d0-start'); await u.start('Sign in, with and'); await u.signIn(); await u.step(1);
    await u.next(); await u.signIn(); await u.step(2); await u.shot('d1-expired');
    await u.next(); await u.signIn(); await u.shot('d2-code'); await u.code(); await u.step(3);
    await u.next(); await u.action('Require MFA'); await u.step(4);
    await u.next(); await u.signIn(); await u.button('Show the QR code').click(); await u.shot('d3-enrol'); await u.code(); await u.page.getByLabel('I stored them').check(); await u.button('Continue').click(); await u.step(5);
    await u.page.getByRole('heading', { name: 'My systems' }).waitFor();
  },
  async colleague(u) {
    await u.start('Give a new colleague'); await u.signIn(); await u.step(1);
    await u.next(); await u.action('Change branch'); await u.pick('Branch', '101 Lakeside'); await u.ok('Change branch'); await u.step(2);
    await u.dialog.waitFor({ state: 'hidden' }); await u.button('Give access to a system').click(); await u.pick('System', 'Charge'); await u.ok('Give access'); await u.step(3);
    await u.dialog.waitFor({ state: 'hidden' }); await u.button('Add a role').click(); await u.pick('Role', 'MAKER'); await u.ok('Add role'); await u.step(4);
    await u.next(); await u.button('Charge charge').click(); await u.step(5);
    if (await u.button('Approve fee').count()) throw new Error('a maker can approve');
    await u.button('Enter fee', true).click(); await u.step(6); await u.shot('d4-charge');
  },
  async second(u) {
    await u.start('A sensitive role'); 
    await u.button('Add a role').click(); await u.pick('Role', 'APPROVER'); await u.reason(); await u.ok('Ask for approval'); await u.step(1); await u.shot('d5-asked');
    await u.next(); await u.button('Approve', true).click(); await u.page.locator('.ant-modal-confirm').getByRole('button', { name: 'Approve' }).click(); await u.step(2);
    await u.next(); await u.button('Add a role').click(); await u.pick('Role', 'APPROVER'); await u.reason(); await u.ok('Ask for approval'); await u.step(3); await u.ok('Cancel');
    await u.next(); await u.step(4); await u.page.getByText('Change approved').first().waitFor(); await u.shot('d6-audit');
  },
  async system(u) {
    await u.start('Open a system and'); await u.button('Charge charge').click(); await u.step(1);
    await u.button('Enter fee', true).click(); await u.step(2);
    await u.next(); await u.page.getByText('to continue to your system').waitFor(); await u.signIn(); await u.step(3);
    await u.button('Approve fee 1').click(); await u.step(4); await u.button('Show what Charge').click(); await u.shot('d7-approved');
    await u.button('Sign out of all systems').click(); await u.page.getByLabel('Username').waitFor();
  },
  async stop(u) {
    await u.start('Stop someone'); await u.button('Approve fee 1').click(); await u.step(1);
    await u.next(); await u.action('Block'); await u.reason(); await u.ok('Block'); await u.step(2);
    await u.next(); await u.button('Approve fee 2').click(); await u.step(3); await u.shot('d8-stopped');
    await u.signIn(); await u.step(4);
  },
  async password(u) {
    await u.start('Reset a Windows'); await u.action('Reset Windows password'); await u.reason(); await u.ok('Ask for approval'); await u.step(1);
    await u.next(); await u.button('Approve', true).click(); await u.page.locator('.ant-modal-confirm').getByRole('button', { name: 'Approve' }).click(); await u.step(2);
    await u.next(); await u.button('Set temporary password').click(); await u.page.locator('input#password').fill('Temp-1234'); await u.ok('Reset password'); await u.step(3); await u.dialog.locator('.ant-modal-footer').getByRole('button', { name: 'Close' }).click();
    await u.next(); await u.signIn(); await u.step(4); await u.button('Change it in Windows').click(); await u.step(5); await u.signIn(); await u.step(6);
  },
  async review(u) {
    await u.start('Review who'); await u.step(1); await u.next(); await u.step(2); await u.button('Export CSV').count(); await u.shot('d9-access');
    await u.next(); await u.page.getByRole('row', { name: /Sita/ }).getByRole('button', { name: 'End' }).click(); await u.page.locator('.ant-modal-confirm').getByRole('button', { name: 'End session' }).click(); await u.step(3);
  },
  async everypage(u) {
    await u.page.locator('.bar select').selectOption('anita'); await u.signIn(); await u.code();
    for (const n of ['Overview', 'Users', 'Approvals', 'Active sessions', 'Systems and roles', 'Branches', 'Settings', 'Audit log', 'Access report', 'My profile']) { await u.page.getByRole('link', { name: n, exact: true }).click(); await u.page.getByRole('heading', { level: 1, name: n === 'My profile' ? 'Anita Karki' : n, exact: true }).waitFor(); }
    await u.page.getByRole('link', { name: 'Systems and roles' }).click(); await u.page.getByRole('link', { name: /Charge/ }).click(); await u.page.getByText('fee.approve').first().waitFor(); await u.shot('d10-system');
  },
};
const phone = async (u) => {
  await u.shot('p0'); await u.page.locator('.grip').click(); await u.shot('p1'); await u.start('Open a system and'); await u.page.locator('.grip').click(); await u.shot('p2'); await u.button('Charge charge').click(); await u.step(1); await u.shot('p3');
  const w = await u.page.evaluate(() => document.documentElement.scrollWidth); if (w > 390) throw new Error(`page is ${w}px wide`);
};
const run = async (name, fn, viewport) => {
  const u = await open(viewport);
  try { await fn(u); if (u.problems.length) throw new Error([...new Set(u.problems)].join('\n')); console.log(`ok    ${name}`); return true; }
  catch (e) { await u.page.screenshot({ path: fileURLToPath(new URL(`../dist-demo/failed-${name}.png`, import.meta.url)) }); console.log(`FAIL  ${name}: ${e.message.slice(0, 700)}`); return false; }
};
const jobs = [...Object.entries(WALKS).map(([n, f]) => () => run(n, f, { width: 1440, height: 900 })), () => run('phone', phone, { width: 390, height: 844 })];
const results = [];
for (let i = 0; i < jobs.length; i += 4) results.push(...(await Promise.all(jobs.slice(i, i + 4).map((j) => j()))));
await browser.close();
process.exit(results.every(Boolean) ? 0 : 1);
