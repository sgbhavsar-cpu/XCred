import { test, expect } from '@playwright/test';
import {
  ADMIN_USERNAME, fieldInput, goToNewCredentialForm, login, registerAndLoginFreshUser,
} from './helpers';
import { apiUser } from './api';

test('search, recently used and health summary work; a non-admin has no Team tab', async ({ page, request }) => {
  await registerAndLoginFreshUser(page, request, 'dash');
  await expect(page.getByRole('tab', { name: 'Team' })).toHaveCount(0);

  // Two logins with the same weak password.
  for (const name of ['Alpha router', 'Beta router']) {
    await goToNewCredentialForm(page);
    await fieldInput(page, 'name').fill(name);
    await fieldInput(page, 'url').fill('https://example.com');
    await fieldInput(page, 'username').fill('root');
    await fieldInput(page, 'password').fill('abc');
    await page.getByRole('button', { name: 'Save Credential' }).click();
    await expect(page.getByRole('heading', { name: 'Add Credential' })).toHaveCount(0);
  }
  await page.getByRole('link', { name: 'Dashboard' }).click();

  const health = page.getByTestId('vault-health');
  await expect(health).toContainText('0 / 100');
  await expect(health.getByRole('button', { name: '2 reused password' })).toBeVisible();
  await health.getByRole('button', { name: '2 weak password' }).click();
  await expect(page.getByTestId('health-list').getByTestId('dashboard-credential')).toHaveCount(2);

  await expect(page.getByTestId('recently-used')).toContainText('Alpha router');

  await page.keyboard.press('Control+k');
  await page.getByRole('textbox', { name: 'Search credentials' }).fill('beta');
  const results = page.getByTestId('search-results');
  await expect(results.getByTestId('dashboard-credential')).toHaveCount(1);
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await results.getByRole('button', { name: 'Copy password of Beta router' }).click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('abc');
});

test('an Admin sees the Team tab and can approve a new account there', async ({ page, request }) => {
  const username = `dt_${Date.now().toString().slice(-7)}`;
  await request.post('/api/auth/register', {
    data: {
      username, email: `${username}@example.com`, password: 'Passw0rd!Passw0rd', keyDerivationSalt: 's',
      publicKey: 'p', encryptedPrivateKey: 'e', privateKeyIv: 'i',
    },
  });
  await apiUser(request, 'dt_other'); // some team activity to show

  await login(page);
  await page.getByRole('tab', { name: 'Team' }).click();
  const row = page.getByTestId('pending-user').filter({ hasText: username });
  await row.getByRole('button', { name: 'Approve' }).click();
  await expect(row).toHaveCount(0);
  await expect(page.getByTestId('team-activity')).toContainText(`${ADMIN_USERNAME}`);
  await expect(page.getByTestId('team-activity')).toContainText('Account approved');
});
