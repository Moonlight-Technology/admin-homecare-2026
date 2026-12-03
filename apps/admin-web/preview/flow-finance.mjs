/** Isolated browser regression with intercepted API fixtures, never a live database.
 * Start a production web build, then run `node preview/flow-finance.mjs` (WEB_URL/CHROME optional).
 */
import assert from 'node:assert/strict';
import puppeteer from 'puppeteer-core';

const browser = await puppeteer.launch({ executablePath: process.env.CHROME ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
const base = process.env.WEB_URL ?? 'http://localhost:3000';
let count = 0;
const check = (name, ok) => { assert.ok(ok, name); count++; console.log(`PASS ${name}`); };
const now = new Date().toISOString();

try {
  for (const width of [1440, 390]) {
    const page = await browser.newPage();
    await page.setViewport({ width, height: 900 });
    const runtimeErrors = [];
    page.on('pageerror', (error) => runtimeErrors.push(error.message));
    let readOnly = false;
    let withdrawalQuery;
    let reveals = 0;
    const calls = { approve: null, reject: null, refund: null, settings: [] };
    const provider = { type: 'FACILITY', facility: { id: 'f1', displayName: 'Klinik Sehat Uji' }, practitioner: null };
    const withdrawal = (id, amount) => ({ id, amount, currency: 'IDR', status: 'PENDING', bankName: 'BCA', accountHolder: 'Klinik Sehat', accountNumberMasked: '••••••7890', transferReference: null, rejectionReason: null, reviewedAt: null, createdAt: now, provider });
    let withdrawals = [withdrawal('w1', '100000.00'), withdrawal('w2', '75000.00')];
    let refunds = [{ id: 'r1', amount: '200000.00', currency: 'IDR', reason: 'CANCELLED', status: 'PENDING', reference: null, processedAt: null, createdAt: now, order: { id: 'o1', code: 'NKS-REFUND-1' }, payment: { gatewayOrderId: 'NKS-REFUND-1-1', paymentType: 'qris', transactionId: 't1' } }];
    let settings = { commissionPercent: '10.00', minimumWithdrawal: '50000.00' };
    let settingsFailures = 0;
    const permissions = () => (readOnly ? ['finance:read'] : ['finance:read', 'finance:manage']);

    await page.setRequestInterception(true);
    page.on('request', async (request) => {
      const url = new URL(request.url());
      if (!url.pathname.startsWith('/api/v1/')) return request.continue();
      const path = url.pathname.replace('/api/v1', '');
      const body = request.postData() ? JSON.parse(request.postData()) : {};
      const respond = (data, status = 200) => request.respond({ status, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': base, 'Access-Control-Allow-Credentials': 'true', 'Access-Control-Allow-Headers': 'authorization,content-type,x-facility-id', 'Access-Control-Allow-Methods': 'GET,POST,PUT,PATCH,OPTIONS' }, body: status === 204 ? '' : JSON.stringify(data) });
      if (request.method() === 'OPTIONS') return respond(null, 204);
      if (path === '/auth/refresh') return respond({ accessToken: 'test-only-token', expiresIn: 900 });
      if (path === '/me') return respond({ user: { id: 'u1', name: 'Finance Uji', email: 'finance@example.test', status: 'ACTIVE', createdAt: now, lastLoginAt: null }, memberships: [{ id: 'm', scopeType: 'PLATFORM', role: { code: 'PLATFORM_SUPER_ADMIN', name: 'Admin' }, facility: null }], platform: { roles: ['PLATFORM_SUPER_ADMIN'], permissions: permissions() }, facility: null });
      if (path === '/admin/withdrawals' && request.method() === 'GET') {
        withdrawalQuery = url.searchParams;
        const status = url.searchParams.get('status');
        const items = status ? withdrawals.filter((item) => item.status === status) : withdrawals;
        return respond({ items, page: 1, limit: 20, total: items.length });
      }
      const wid = path.match(/^\/admin\/withdrawals\/(w\d)\/(reveal|approve|reject)$/);
      if (wid) {
        const [, id, action] = wid;
        if (action === 'reveal') { reveals++; return respond({ accountNumber: '1234567890' }); }
        if (action === 'approve') { calls.approve = body; withdrawals = withdrawals.map((item) => (item.id === id ? { ...item, status: 'PAID', transferReference: body.transferReference, reviewedAt: now } : item)); return respond({}); }
        calls.reject = body; withdrawals = withdrawals.map((item) => (item.id === id ? { ...item, status: 'REJECTED', rejectionReason: body.reason, reviewedAt: now } : item)); return respond({});
      }
      if (path === '/admin/refunds' && request.method() === 'GET') {
        const status = url.searchParams.get('status');
        const items = status ? refunds.filter((item) => item.status === status) : refunds;
        return respond({ items, page: 1, limit: 20, total: items.length });
      }
      if (path === '/admin/refunds/r1/complete') { calls.refund = body; refunds = refunds.map((item) => ({ ...item, status: 'REFUNDED', reference: body.reference, processedAt: now })); return respond({}); }
      if (path === '/admin/finance/settings' && request.method() === 'GET') return respond(settings);
      if (path === '/admin/finance/settings' && request.method() === 'PUT') {
        calls.settings.push(body);
        if (++settingsFailures === 1) return respond({ code: 'VALIDATION_FAILED', message: 'Data tidak valid', details: { fields: { commissionPercent: ['commissionPercent must be between 0 and 100'] } } }, 422);
        settings = { commissionPercent: Number(body.commissionPercent).toFixed(2), minimumWithdrawal: Number(body.minimumWithdrawal).toFixed(2) }; return respond(settings);
      }
      return respond({ code: 'TEST_ROUTE_MISSING', message: path }, 404);
    });

    const has = (text) => page.waitForFunction((value) => document.body.innerText.includes(value), { timeout: 10000 }, text);
    const click = async (text, selector = 'button') => {
      const handle = await page.waitForFunction((label, sel) => [...document.querySelectorAll(sel)].find((element) => element.offsetParent !== null && element.textContent.trim() === label), { timeout: 10000 }, text, selector);
      await handle.asElement().click();
    };
    const visibleButtons = () => page.evaluate(() => [...document.querySelectorAll('button')].filter((element) => element.offsetParent !== null).map((element) => element.textContent.trim()));
    const field = async (label, value) => {
      const handle = await page.waitForFunction((text) => {
        const element = [...document.querySelectorAll('[role="dialog"] label')].find((item) => item.textContent.replace('*', '').trim() === text);
        return element && document.getElementById(element.htmlFor);
      }, { timeout: 10000 }, label);
      await handle.asElement().focus(); await page.keyboard.down('Control'); await page.keyboard.press('KeyA'); await page.keyboard.up('Control'); await page.keyboard.press('Backspace'); await handle.asElement().type(value);
    };
    const settingsField = async (label, value) => {
      const handle = await page.waitForFunction((text) => {
        const element = [...document.querySelectorAll('label')].find((item) => item.textContent.replace('*', '').trim() === text);
        return element && document.getElementById(element.htmlFor);
      }, { timeout: 10000 }, label);
      await handle.asElement().focus(); await page.keyboard.down('Control'); await page.keyboard.press('KeyA'); await page.keyboard.up('Control'); await page.keyboard.press('Backspace'); await handle.asElement().type(value);
    };
    const overflow = async (name) => check(`${width}: ${name} no horizontal overflow`, await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));

    // Withdrawals: queue, reveal, pay, reject.
    await page.goto(`${base}/admin/finance`, { waitUntil: 'networkidle0' }); await has('Klinik Sehat Uji');
    check(`${width}: queue defaults to pending withdrawals`, withdrawalQuery.get('status') === 'PENDING' && (await page.evaluate(() => document.body.innerText)).includes('100.000'));
    if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/finance-${width}.png`, fullPage: true });
    check(`${width}: account is masked in the list`, await page.evaluate(() => document.body.innerText.includes('••••••7890') && !document.body.innerText.includes('1234567890')));
    await overflow('withdrawals');
    await click('Lihat rekening'); await has('Rekening tujuan');
    check(`${width}: nothing revealed before asking`, reveals === 0 && !(await page.evaluate(() => document.body.innerText.includes('1234567890'))));
    await click('Tampilkan nomor lengkap'); await has('1234567890');
    check(`${width}: reveal asked the API once`, reveals === 1);
    await overflow('reveal dialog'); await click('Tutup');
    await click('Tandai dibayar'); await has('Referensi transfer');
    check(`${width}: pay needs a reference`, await page.evaluate(() => [...document.querySelectorAll('[role="dialog"] button')].find((element) => element.textContent.trim() === 'Simpan').disabled));
    await field('Referensi transfer', 'TRX-20261203-1'); await click('Simpan', '[role="dialog"] button'); await has('Penarikan ditandai sudah dibayar.');
    check(`${width}: payout recorded with its reference`, calls.approve?.transferReference === 'TRX-20261203-1');
    await click('Tolak'); await field('Alasan penolakan', 'Nama rekening tidak sesuai'); await click('Tolak penarikan', '[role="dialog"] button'); await has('Tidak ada penarikan yang menunggu');
    check(`${width}: rejection sent with its reason`, calls.reject?.reason === 'Nama rekening tidak sesuai');
    await page.select('#withdrawal-filter', 'PAID'); await has('Referensi transfer: TRX-20261203-1');
    check(`${width}: paid filter shows the reference`, withdrawalQuery.get('status') === 'PAID');

    // Refunds.
    await click('Refund', '[role="tab"]'); await has('NKS-REFUND-1'); await has('Dibatalkan');
    await has('Sistem tidak mengirim refund otomatis');
    await overflow('refunds');
    await click('Catat refund'); await field('Referensi refund', 'MID-REF-9'); await click('Simpan', '[role="dialog"] button'); await has('Refund dicatat.');
    check(`${width}: refund recorded with its reference`, calls.refund?.reference === 'MID-REF-9');
    await has('Tidak ada refund yang menunggu');

    // Settings.
    await click('Pengaturan', '[role="tab"]'); await has('Komisi platform');
    await settingsField('Komisi platform (%)', '120'); await click('Simpan pengaturan'); await has('commissionPercent must be between 0 and 100');
    check(`${width}: field error shown from the API`, calls.settings.length === 1);
    await settingsField('Komisi platform (%)', '12.5'); await click('Simpan pengaturan'); await has('Pengaturan keuangan disimpan.');
    check(`${width}: settings saved`, calls.settings.length === 2 && calls.settings[1].commissionPercent === '12.5' && calls.settings[1].minimumWithdrawal === '50000.00');
    await overflow('settings');

    // A finance reader can look but not act.
    readOnly = true; withdrawals = [withdrawal('w9', '60000.00')]; refunds = [{ ...refunds[0], status: 'PENDING', reference: null }];
    await page.goto(`${base}/admin/finance`, { waitUntil: 'networkidle0' }); await has('Klinik Sehat Uji');
    const buttons = await visibleButtons();
    check(`${width}: reader sees no payout buttons`, !buttons.some((label) => ['Lihat rekening', 'Tandai dibayar', 'Tolak'].includes(label)));
    await click('Refund', '[role="tab"]'); await has('NKS-REFUND-1');
    check(`${width}: reader sees no refund button`, !(await visibleButtons()).includes('Catat refund'));
    await click('Pengaturan', '[role="tab"]'); await has('Anda memiliki akses baca saja');
    check(`${width}: reader cannot edit settings`, await page.evaluate(() => [...document.querySelectorAll('main input, form input')].every((element) => element.disabled)) && !(await visibleButtons()).includes('Simpan pengaturan'));
    check(`${width}: no runtime errors`, runtimeErrors.length === 0);
    await page.close();
  }
  console.log(`${count} checks passed with isolated API fixtures. Not a live integration test.`);
} finally { await browser.close(); }
