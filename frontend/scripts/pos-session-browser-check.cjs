const assert = require('node:assert/strict');
const { chromium } = require('C:/Users/aswin/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');

(async () => {
  const browser = await chromium.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  try {
    const context = await browser.newContext({ serviceWorkers: 'block' });
    const profile = { id: 'qa-admin', name: 'QA Admin', email: 'qa-admin@example.test', role: 'restaurant_admin', appRole: 'Restaurant Admin', storeId: 'QA-STORE', allowedStoreIds: ['QA-STORE'] };
    const restaurantCashier = { id: 'restaurant-cashier', name: 'Restaurant cashier', email: 'restaurant@example.test', role: 'Cashier', status: 'Active', storeId: 'QA-STORE', posAssignment: 'restaurant' };
    const erpCashier = { id: 'erp-cashier', name: 'ERP cashier', email: 'erp@example.test', role: 'Cashier', status: 'Active', storeId: 'QA-STORE', posAssignment: 'erp' };
    const rows = [
      { state_key: 'vestora-stores', state_value: [{ id: 'QA-STORE', name: 'QA Store', branch: 'Test', status: 'Active' }], updated_at: '1' },
      { state_key: 'vestora-users', state_value: [restaurantCashier, erpCashier], updated_at: '1' },
    ];
    await context.route('**/api/**', async (route) => {
      const url = new URL(route.request().url());
      let data = [];
      if (url.pathname.endsWith('/profile/')) data = profile;
      else if (url.pathname.endsWith('/state/')) {
        if (route.request().method() === 'PUT') {
          const body = route.request().postDataJSON();
          data = { state_key: body.key, state_value: body.value, updated_at: String(Date.now()) };
          const index = rows.findIndex((row) => row.state_key === body.key);
          if (index >= 0) rows[index] = data;
          else rows.push(data);
        } else data = url.searchParams.has('key') ? rows.filter((row) => row.state_key === url.searchParams.get('key')) : rows;
      }
      await route.fulfill({ contentType: 'application/json', body: JSON.stringify(data) });
    });
    await context.addInitScript(({ profile, restaurantCashier }) => {
      localStorage.setItem('uvpro-aws-session', JSON.stringify({ access_token: 'qa-access', refresh_token: 'qa-refresh', user: { id: profile.id, email: profile.email, app_metadata: { vestora: profile } } }));
      localStorage.setItem('vestora-selected-store', 'QA-STORE');
      localStorage.setItem('vestora-pos-cashier', JSON.stringify(restaurantCashier));
      if (!sessionStorage.getItem('uvpro-workspace-location')) sessionStorage.setItem('uvpro-workspace-location', JSON.stringify({ active: 'pos' }));
    }, { profile, restaurantCashier });
    const page = await context.newPage();
    page.on('pageerror', (error) => console.error('Browser error:', error.stack));
    page.on('requestfailed', (request) => console.error('Failed request:', request.url(), request.failure()?.errorText));
    await page.goto('http://127.0.0.1:5173/');
    await page.getByRole('heading', { name: 'Open shift' }).waitFor({ timeout: 20000 });
    assert.equal(await page.evaluate(() => localStorage.getItem('vestora-erp-pos-cashier')), null);

    await page.getByRole('button', { name: 'Exit POS' }).first().click();
    await page.getByRole('button', { name: 'ERP POS' }).first().click();
    await page.getByRole('heading', { name: 'Cashier login' }).waitFor({ timeout: 20000 });
    assert.equal(await page.getByText('Restaurant cashier', { exact: true }).count(), 0);

    await page.evaluate(() => sessionStorage.setItem('uvpro-workspace-location', JSON.stringify({ active: 'supermarket-pos' })));
    await page.reload();
    try { await page.getByRole('heading', { name: 'Cashier login' }).waitFor({ timeout: 20000 }); }
    catch (error) {
      console.log(await page.evaluate(() => ({ workspace: sessionStorage.getItem('uvpro-workspace-location'), headings: [...document.querySelectorAll('h1,h2')].map((item) => item.textContent), body: document.body.innerText.slice(0, 900) })));
      throw error;
    }
    await page.getByText('ERP cashier', { exact: true }).waitFor();
    assert.equal(await page.getByText('Restaurant cashier', { exact: true }).count(), 0);
    assert.equal(await page.evaluate(() => localStorage.getItem('vestora-erp-pos-cashier')), null);
    console.log('PASS: Restaurant cashier session leaves ERP POS at its own cashier login after refresh.');
  } finally {
    await browser.close();
  }
})().catch((error) => { console.error(error); process.exitCode = 1; });
