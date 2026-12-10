// Local visual smoke test. All API traffic is intercepted; no production records.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'C:/Users/aswin/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');
const base = process.env.UI_TEST_URL || 'http://127.0.0.1:4173';
const output = path.resolve(process.env.UI_SCREENSHOT_DIR || 'node_modules/.design-tools/screenshots');
fs.mkdirSync(output, { recursive: true });

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  const errors = [];
  const profile = { id: 'design-review', name: 'Alex Morgan', email: 'review@example.test', role: 'restaurant_admin', appRole: 'Restaurant Admin', isSuperuser: false, storeId: 'QA-DESIGN', allowedStoreIds: ['QA-DESIGN'] };
  const stores = [{ id: 'QA-DESIGN', name: 'The Green Table', branch: 'Indiranagar', status: 'Active', type: 'Store', address: 'Design preview only' }];
  const rows = new Map();
  const put = (key, value) => rows.set(key, { state_key: key, state_value: value, updated_at: '1' });
  put('vestora-stores', stores);
  put('vestora-users', [{ id: 'qa-cashier', name: 'Jordan Lee', email: 'cashier@example.test', role: 'Cashier', storeId: 'QA-DESIGN', status: 'Active' }]);
  put('vestora-inventory-QA-DESIGN', [{ id: 'QA-RICE', name: 'Basmati rice', sku: 'RICE-001', barcode: '890987654321', category: 'Grains', unit: 'kg', stock: 42, reorder: 10, price: 120, cost: 126, sellingPrice: 150, gstRate: 5, updatedAt: new Date().toISOString() }]);
  put('vestora-inventory-vendors-QA-DESIGN', [{ id: 'qa-vendor', name: 'QA Supplier' }]);
  put('vestora-menu-items-QA-DESIGN', [{ id: 'QA-MENU', name: 'Garden grain bowl', category: 'Mains', price: 280, tax: 5, status: 'Active' }]);
  put('vestora-sales-ledger', Array.from({ length: 24 }, (_, i) => ({ id: `QA-BILL-${i}`, billNo: `QA-${i}`, storeId: 'QA-DESIGN', createdAt: new Date().toISOString(), total: 420 + i * 40, orderType: i % 3 ? 'Dine-in' : 'Takeaway', payment: i % 2 ? 'UPI' : 'Card', items: [{ id: 'QA-MENU', name: 'Garden grain bowl', qty: 2, price: 280 }] })));
  let revision = 1;
  async function contextFor(authenticated, viewport, superAdmin = false) {
    const context = await browser.newContext({ viewport, reducedMotion: 'reduce', serviceWorkers: 'block' });
    const sessionProfile = superAdmin ? { ...profile, role: 'super_admin', appRole: 'Super Admin', isSuperuser: true } : profile;
    await context.route('**/api/**', async route => {
      const request = route.request();
      const url = new URL(request.url());
      let data = [];
      if (url.pathname.endsWith('/profile/')) data = sessionProfile;
      else if (url.pathname.endsWith('/state/')) {
        if (request.method() === 'PUT') {
          const body = request.postDataJSON();
          data = { state_key: body.key, state_value: body.value, updated_at: String(++revision) };
          rows.set(body.key, data);
        } else data = url.searchParams.has('key') ? [rows.get(url.searchParams.get('key'))].filter(Boolean) : [...rows.values()];
      } else if (url.pathname.endsWith('/cashier-login/')) data = rows.get('vestora-users').state_value[0];
      await route.fulfill({ contentType: 'application/json', body: JSON.stringify(data) });
    });
    if (authenticated) await context.addInitScript(({ profile }) => {
      localStorage.setItem('uvpro-aws-session', JSON.stringify({ access_token: 'local-preview', refresh_token: 'local-preview', user: { id: profile.id, email: profile.email, user_metadata: { name: profile.name }, app_metadata: { vestora: profile } } }));
      localStorage.setItem('vestora-selected-store', 'QA-DESIGN');
    }, { profile: sessionProfile });
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(base);
    return page;
  }
  const capture = async (page, name) => {
    await page.evaluate(async () => { await document.fonts.ready; await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))); });
    await page.waitForTimeout(200);
    await page.screenshot({ path: path.join(output, `${name}.png`), fullPage: true, animations: 'disabled' });
    if (!(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1))) console.log(name, await page.evaluate(() => [...document.querySelectorAll('body *')].filter(e => e.getBoundingClientRect().right > innerWidth + 2).slice(0, 20).map(e => ({ tag: e.tagName, class: e.className, right: e.getBoundingClientRect().right }))));
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), `${name}: page overflows horizontally`);
  };
  try {
    const page = await contextFor(true, {width:1440,height:1000});
    await page.getByRole('heading',{name:'Operational reports',exact:true}).waitFor();
    await page.waitForFunction(()=>window.vestoraCloudStateReady===true);
    const nav=page.getByRole('navigation');
    await nav.getByRole('button',{name:'Purchase',exact:true}).click();
    await nav.getByRole('button',{name:'Purchase order',exact:true}).click();
    await page.getByRole('button',{name:'Create purchase order',exact:true}).click();
    const po=page.locator('.purchase-order-form');
    await po.getByRole('combobox',{name:'Vendor',exact:true}).fill('QA');
    await po.getByRole('option',{name:'QA Supplier',exact:true}).click();
    const item=po.getByRole('combobox',{name:'Inventory item 1',exact:true});
    await item.fill('rice');
    await item.press('Enter');
    await page.waitForFunction(()=>document.activeElement?.getAttribute('aria-label')==='Quantity 1');
    await po.getByLabel('Quantity 1',{exact:true}).fill('2');
    await po.locator('[data-purchase-column="gst"] [role="combobox"]').press('Enter');
    await po.getByRole('combobox',{name:'Inventory item 2',exact:true}).waitFor();
    await page.waitForFunction(()=>document.activeElement?.getAttribute('aria-label')==='Inventory item 2');
    assert.equal(rows.has('vestora-purchase-orders-QA-DESIGN'),false,'Enter must not save order');
    const poSaved=page.waitForResponse(r=>r.request().method()==='PUT' && r.request().postDataJSON()?.key==='vestora-purchase-orders-QA-DESIGN');
    await po.getByRole('button',{name:'Save draft',exact:true}).click();
    await poSaved;
    await po.waitFor({state:'hidden'});
    assert.equal(rows.get('vestora-purchase-orders-QA-DESIGN').state_value.length,1);
    assert.equal(rows.get('vestora-inventory-QA-DESIGN').state_value[0].stock,42);
    console.log('PASS: PO item selection -> quantity; GST Enter -> new item search; explicit draft save; unchanged stock.');
    await nav.getByRole('button',{name:'Purchase entry',exact:true}).click();
    await page.getByRole('button',{name:'Add purchase entry',exact:true}).first().click();
    const entry=page.locator('.purchase-entry-modal');
    await entry.locator('.purchase-meta-grid select').first().selectOption('QA Supplier');
    await entry.getByRole('textbox',{name:'Supplier invoice number',exact:true}).fill('QA-FLOW-001');
    await entry.getByRole('button',{name:'Add line',exact:true}).click();
    await entry.getByRole('combobox',{name:'Inventory item 1',exact:true}).fill('rice');
    await entry.getByRole('combobox',{name:'Inventory item 1',exact:true}).press('Enter');
    const qty=entry.locator('[data-purchase-column="quantity"] input').first();
    await page.waitForFunction(()=>document.activeElement?.closest('[data-purchase-column="quantity"]'));
    await qty.fill('3');
    await entry.locator('[data-purchase-column="tax"] [role="combobox"]').first().press('Enter');
    await entry.getByRole('combobox',{name:'Inventory item 2',exact:true}).waitFor();
    await page.waitForFunction(()=>document.activeElement?.getAttribute('aria-label')==='Inventory item 2');
    assert.equal(rows.has('vestora-purchase-drafts-QA-DESIGN'),false,'Enter must not save purchase');
    const entrySaved=page.waitForResponse(r=>r.request().method()==='PUT' && r.request().postDataJSON()?.key==='vestora-purchase-drafts-QA-DESIGN');
    await entry.getByRole('button',{name:'Save draft',exact:true}).click();
    await entrySaved;
    await entry.waitFor({state:'hidden'});
    assert.equal(rows.get('vestora-purchase-drafts-QA-DESIGN').state_value.length,1);
    assert.equal(rows.get('vestora-inventory-QA-DESIGN').state_value[0].stock,42);
    console.log('PASS: Purchase entry selection -> quantity; GST Enter -> new item search; explicit draft save; unchanged stock.');
    assert.deepEqual(errors,[]);
  } finally {await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});