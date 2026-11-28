// RT's own cascade (Customer -> Orders, a non-lazy child) with the refresh
// button: refreshing the child, the parent, unsaved parent changes, repeated
// refreshes, the field locked during a slow refresh, saving.
const H = require('./helper');
const { BASE, CF, TICKET, check, eq, rtCoreHistoryRace, flag } = H;
const original = H.readSrc();     // put back at the end
const src = H.readSrc();
const o = (name, category) => ({ name, category });
const save = () => H.writeSrc(src);
src['Customer'] = ['Acme', 'Globex', 'Initech'];
src['Orders'] = [o('A-1001','Acme'), o('A-1002','Acme'), o('G-2001','Globex'), o('I-3001','Initech')];
save();
H.clearCaches();

(async () => {
  const b = await H.launch();
  const page = await (await b.newContext({ viewport: { width: 1100, height: 760 } })).newPage();
  const errors = []; page.on('pageerror', e => { if (!rtCoreHistoryRace(e)) errors.push(e.message); });
  page.on('console', m => { if (m.type() === 'error' && !/404/.test(m.text())) errors.push(m.text()); });

  await H.login(page);

  const W = id => page.locator(`.refresh-external-cf[data-cf-id="${id}"]`);
  // Open a TomSelect by clicking its control. Dropdowns with a search box
  // (RT: 10+ values; or RT-Extension-CFAlwaysSearch) ignore the first click
  // after being closed with Escape, so click again if nothing opened.
  const openCtl = async ctl => { await ctl.click();
    try { await page.locator('.ts-dropdown:visible .option').first().waitFor({ timeout: 1200 }); }
    catch (e) { await ctl.click(); await page.locator('.ts-dropdown:visible .option').first().waitFor({ timeout: 5000 }); } };
  const visible  = id => page.locator(`select[name$="CustomField-${id}-Values"] option`).evaluateAll(os => os.map(o => o.value).filter(v => v !== ''));
  const complete = id => page.locator(`select[name$="CustomField-${id}-Values-Complete"] option`).evaluateAll(os => os.map(o => o.value).filter(v => v !== ''));
  const value    = id => page.locator(`select[name$="CustomField-${id}-Values"]`).inputValue();
  const shown    = async id => { await openCtl(W(id).locator('.ts-control')); await page.waitForTimeout(250);
                     const t = await page.locator('.ts-dropdown:visible .option').allTextContents(); await page.keyboard.press('Escape'); return t.filter(x => x !== '(no value)'); };
  const pick     = async (id, txt) => { await openCtl(W(id).locator('.ts-control')); await page.locator('.ts-dropdown:visible .option', { hasText: txt }).first().click(); await page.waitForTimeout(300); };
  const refresh  = async id => { const r = page.waitForResponse(r => r.url().includes('/Helpers/RefreshExternalCF')); await W(id).locator('.refresh-external-cf-button').click(); await r;
                     await page.waitForSelector(`.refresh-external-cf[data-cf-id="${id}"] select.tomselected`); await page.waitForTimeout(400); };
  const shot     = async name => { if (!process.env.SCREENSHOTS) return; const box = await page.locator(`.refresh-external-cf[data-cf-id="${CF.Customer}"]`).locator('xpath=ancestor::*[contains(@class,"card")][1]').boundingBox();
                     await H.screenshot(page, 'cascade-' + name, { clip: { x: box.x - 4, y: box.y - 4, width: box.width + 8, height: box.height + 200 } }); };
  const open = async () => { await page.goto(`${BASE}/Ticket/ModifyAll.html?id=${TICKET}`); await page.waitForSelector(`.refresh-external-cf[data-cf-id="${CF.Orders}"] select.tomselected`);
                     await W(CF.Customer).evaluate(e => e.scrollIntoView({ block: 'center' })); };

  // --- Setup: save Customer=Acme on the ticket
  await open();
  await pick(CF.Customer, 'Acme');
  await page.locator('[name=SubmitTicket]:visible').last().click(); await page.waitForTimeout(2000);
  await open();
  check('0. Customer saved as Acme', await value(CF.Customer) === 'Acme');
  check('0. Orders filtered to Acme', eq(await shown(CF.Orders), ['A-1001','A-1002']), JSON.stringify(await shown(CF.Orders)));

  // --- 1. New order for the selected customer (and one for another) appears in the source
  src['Orders'].push(o('A-1003','Acme'), o('G-2002','Globex')); save();
  await pick(CF.Orders, 'A-1002');
  await open(); await pick(CF.Orders, 'A-1002');
  check('1. Before refresh: Orders still cached', eq(await shown(CF.Orders), ['A-1001','A-1002']));
  await refresh(CF.Orders);
  const s1 = await shown(CF.Orders);
  check('1. Refresh Orders: new Acme order appears, Globex orders hidden', eq(s1, ['A-1001','A-1002','A-1003']), JSON.stringify(s1));
  check('1. Unsaved Orders selection (A-1002) kept', await value(CF.Orders) === 'A-1002', await value(CF.Orders));
  check('1. Hidden full list has every category incl. new G-2002', eq((await complete(CF.Orders)).sort(), ['A-1001','A-1002','A-1003','G-2001','G-2002','I-3001']), JSON.stringify(await complete(CF.Orders)));
  check('1. Customer untouched', await value(CF.Customer) === 'Acme');
  await openCtl(W(CF.Orders).locator('.ts-control')); await page.waitForTimeout(250); await shot('1-orders-refreshed-acme'); await page.keyboard.press('Escape');

  // --- 2. Switch customer after the child was refreshed: cascade still wired to the new child
  await pick(CF.Customer, 'Globex');
  const s2 = await shown(CF.Orders);
  check('2. Change Customer -> Globex after refresh: shows Globex orders incl. new G-2002', eq(s2, ['G-2001','G-2002']), JSON.stringify(s2));

  // --- 3. Unsaved customer change, then refresh Orders: uses the currently selected (unsaved) customer
  src['Orders'].push(o('I-3002','Initech')); save();
  await pick(CF.Customer, 'Initech');
  check('3. Initech before refresh', eq(await shown(CF.Orders), ['I-3001']));
  await refresh(CF.Orders);
  const s3 = await shown(CF.Orders);
  check('3. Unsaved Customer=Initech, refresh Orders: shows I-3001, I-3002', eq(s3, ['I-3001','I-3002']), JSON.stringify(s3));
  check('3. Customer still Initech', await value(CF.Customer) === 'Initech');

  // --- 4. Refresh repeatedly: no duplicated/stale filtering
  await refresh(CF.Orders); await refresh(CF.Orders);
  check('4. After 2 more refreshes: still exactly Initech orders', eq(await shown(CF.Orders), ['I-3001','I-3002']));
  await pick(CF.Customer, 'Acme');
  check('4. Then switch to Acme: Acme orders', eq(await shown(CF.Orders), ['A-1001','A-1002','A-1003']));

  // --- 5. Refresh the *parent* (new customer), then the child
  src['Customer'].push('Hooli'); src['Orders'].push(o('H-5001','Hooli')); save();
  await refresh(CF.Customer);
  check('5. Refresh Customer: Hooli appears, Acme still selected', (await shown(CF.Customer)).includes('Hooli') && await value(CF.Customer) === 'Acme');
  await pick(CF.Customer, 'Globex');
  check('5. After parent refresh, changing Customer still filters Orders', eq(await shown(CF.Orders), ['G-2001','G-2002']));
  await pick(CF.Customer, 'Hooli');
  check('5. Hooli selected, Orders not yet refreshed: no Hooli orders', eq(await shown(CF.Orders), []));
  await refresh(CF.Orders);
  check('5. Refresh Orders: H-5001 appears for Hooli', eq(await shown(CF.Orders), ['H-5001']));

  // --- 6. Field locked while a slow refresh runs
  flag('slow', true);
  H.clearCaches([CF.Orders]);
  await W(CF.Orders).locator('.refresh-external-cf-button').click(); await page.waitForTimeout(800);
  const locked = await W(CF.Orders).evaluate(w => ({ busy: w.classList.contains('refresh-external-cf-busy'), tsDisabled: w.querySelector('select.tomselected').tomselect.isDisabled }));
  await H.screenshot(page, '6-locked-during-refresh', { clip: await W(CF.Orders).boundingBox().then(b => ({ x: b.x - 4, y: b.y - 28, width: b.width + 8, height: b.height + 34 })) });
  check('6. During slow refresh: Orders field disabled', locked.busy && locked.tsDisabled, JSON.stringify(locked));
  await page.waitForSelector(`.refresh-external-cf[data-cf-id="${CF.Orders}"]:not(.refresh-external-cf-busy) select.tomselected`, { timeout: 20000 });
  flag('slow', false);
  const after = await W(CF.Orders).evaluate(w => w.querySelector('select.tomselected').tomselect.isDisabled);
  check('6. After refresh: field enabled again', after === false);

  // --- 7. Pick a refreshed value and save
  await pick(CF.Orders, 'H-5001');
  await page.locator('[name=SubmitTicket]:visible').last().click(); await page.waitForTimeout(2000);
  await page.goto(`${BASE}/Ticket/Display.html?id=${TICKET}`); await page.waitForTimeout(1000);
  const body = await page.locator('body').innerText();
  check('7. Saved: Customer=Hooli, Orders=H-5001', /Hooli/.test(body) && /H-5001/.test(body));

  check('No JS errors', errors.length === 0, errors.join(' | '));
  H.done();
  H.writeSrc(original); H.clearCaches([CF.Customer, CF.Orders]);
  await b.close();
})().catch(e => { flag('slow', false); H.writeSrc(original); H.clearCaches([CF.Customer, CF.Orders]); H.crash(e); });
