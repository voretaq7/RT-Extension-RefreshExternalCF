// Lazy loading (RefreshExternalCF's %RefreshExternalCFLazy) on the ticket
// pages. Fields from setup.pl (General queue, the test ticket):
//   Client         eager parent
//   Client Orders  lazy (focus), based on Client, source HAS ExternalValuesForCategory
//   Vendor         eager parent
//   Vendor Orders  lazy (focus), based on Vendor, source WITHOUT it (fallback)
//   Big List       lazy (visible), multi-value, no parent
const H = require('./helper');
const { BASE, CF, TICKET, LAZY_IDS: LAZY, J, eq, rtCoreHistoryRace, clearCaches, flag, mark, fetchesSince, clearsSince, resetTicket, ticketValues } = H;
let lastStep = '';
const check = (label, cond, detail) => { lastStep = label; H.check(label, cond, detail); };

// ---- source data --------------------------------------------------------
const o = (name, category) => ({ name, category });
const src = H.readSrc();
Object.assign(src, {
  'Client': ['Acme', 'Globex', 'Initech'],
  'Client Orders': [o('A-1001','Acme'), o('A-1002','Acme'), o('G-2001','Globex'), o('G-2002','Globex'), o('I-3001','Initech')],
  'Vendor': ['North', 'South'],
  'Vendor Orders': [o('N-1','North'), o('N-2','North'), o('S-1','South')],
  'Big List': Array.from({ length: 12 }, (_, i) => 'Item ' + String(i + 1).padStart(2, '0')),
});
const saveSrc = () => H.writeSrc(src);
const lazyFetches = m => fetchesSince(m).filter(f => /^(Client Orders|Vendor Orders|Big List)/.test(f));

(async () => {
  saveSrc(); clearCaches(); flag('slow', false); flag('fail', false); resetTicket();

  const b = await H.launch();
  const page = await (await b.newContext({ viewport: { width: 1200, height: 800 } })).newPage();
  const errors = [];
  page.on('pageerror', e => { if (rtCoreHistoryRace(e)) return; errors.push(e.message); console.log(`   [page error after "${lastStep}"] ${e.message}\n${(e.stack || '').split('\n').slice(1, 5).join('\n')}`); });
  page.on('console', m => { if (m.type() === 'error' && !/404|Failed to load resource|Response Status Error/.test(m.text()) && !/^htmx:(afterRequest|sendAbort|abort)$/.test(m.text().trim())) errors.push(m.text()); });
  let helperRequests = 0;
  page.on('request', r => { if (r.url().includes('/Helpers/RefreshExternalCF')) helperRequests++; });

  await H.login(page);

  const W = id => page.locator(`.refresh-external-cf[data-cf-id="${id}"]`).first();
  const info = id => W(id).evaluate(w => ({
    state: w.dataset.lazyState || '', scope: w.dataset.scopeValue,
    busy: w.classList.contains('refresh-external-cf-busy'),
    opts: [...w.querySelectorAll('select:not([name$="-Complete"]) option')].map(x => x.value).filter(Boolean),
    selected: [...w.querySelectorAll('select:not([name$="-Complete"]) option')].filter(x => x.selected).map(x => x.value).filter(Boolean),
  }));
  const idle = async (id, timeout = 20000) => {
    await page.waitForFunction(id => { const w = document.querySelector(`.refresh-external-cf[data-cf-id="${id}"]`);
      return w && !w.classList.contains('refresh-external-cf-busy') && !w._rexcfInFlight; }, id, { timeout });
    await page.waitForTimeout(300);
  };
  const pick = async (id, text) => {
    await W(id).locator('.ts-control').click();
    await page.locator('.ts-dropdown:visible .option', { hasText: text }).first().click();
    await page.waitForTimeout(150);
  };
  const open = async (url = `/Ticket/ModifyAll.html?id=${TICKET}`) => {
    await page.goto(BASE + url, { referer: BASE + '/' });
    await page.waitForLoadState('networkidle'); await page.waitForTimeout(500);
  };
  const shot = async (name, id, extra = 220) => {
    await W(id).evaluate(w => { const r = w.getBoundingClientRect(); if (r.top < 60 || r.bottom > innerHeight - 260) window.scrollBy(0, r.top - 200); });
    await page.waitForTimeout(150);
    const box = await W(id).boundingBox();
    await H.screenshot(page, 'lazy-' + name, { clip: { x: box.x - 10, y: box.y - 40, width: box.width + 20, height: box.height + extra } });
  };

  // ---------------------------------------------------------------------
  console.log('--- Page loads');
  let m = mark();
  await open(`/Ticket/Display.html?id=${TICKET}`); await page.waitForTimeout(1500);
  check('1. Ticket Display (view only): no fetch for any lazy field', lazyFetches(m).length === 0, J(fetchesSince(m)));
  check('1. Hidden inline-edit form holds placeholders',
    eq(await page.$$eval('.refresh-external-cf[data-lazy-state]', ws => ws.map(w => w.dataset.cfId + ':' + w.dataset.lazyState)), LAZY.map(id => id + ':placeholder')),
    J(await page.$$eval('.refresh-external-cf[data-lazy-state]', ws => ws.map(w => w.dataset.cfId + ':' + w.dataset.lazyState))));

  m = mark();
  await open();
  const bigVisibleAtLoad = await W(CF.BigList).evaluate(w => { const r = w.getBoundingClientRect(); return r.top < innerHeight && r.bottom > 0; });
  check('2. Jumbo page load: no fetch for Client Orders / Vendor Orders', !lazyFetches(m).some(f => /Orders/.test(f)), J(fetchesSince(m)));
  check('2. Big List (visible mode) not fetched while off screen', bigVisibleAtLoad || !lazyFetches(m).some(f => /Big List/.test(f)), `visibleAtLoad=${bigVisibleAtLoad}`);
  let ci = await info(CF.ClientOrders), vi = await info(CF.VendorOrders), bi = await info(CF.BigList);
  check('2. Placeholders hold only the saved values',
    ci.state === 'placeholder' && eq(ci.opts, ['A-1001']) && eq(ci.selected, ['A-1001']) &&
    vi.state === 'placeholder' && eq(vi.opts, ['N-1']) && eq(bi.selected.sort(), ['Item 03', 'Item 07']),
    J({ ci, vi, bi }));
  await shot('1-placeholder', CF.ClientOrders, 80);

  // let anything the screenshot's scrolling started (Big List is 'visible') finish first
  await page.waitForFunction(() => !document.querySelector('.refresh-external-cf-busy'), null, { timeout: 20000 });
  await page.waitForLoadState('networkidle'); await page.waitForTimeout(500);
  clearCaches(); m = mark();
  await open(`/Ticket/Create.html?Queue=${H.fixture.queue}`);
  check('2b. Ticket Create page: no fetch for the Orders fields (focus mode)', !lazyFetches(m).some(f => /Orders/.test(f)), J(fetchesSince(m)));
  await page.waitForFunction(() => !document.querySelector('.refresh-external-cf-busy'), null, { timeout: 20000 }); await page.waitForTimeout(400);
  const createStates = await page.$$eval('.refresh-external-cf[data-lazy-state]', ws => ws.map(w => w.dataset.cfId + ':' + w.dataset.lazyState));
  const bigOnScreen = lazyFetches(m).includes('Big List');
  check('2b. Create page: Orders fields are placeholders; Big List (visible mode) loaded only because it is on screen',
    eq(createStates, LAZY.map(id => id + ':' + ( id === CF.BigList && bigOnScreen ? 'loaded' : 'placeholder' ))), `${J(createStates)} bigOnScreen=${bigOnScreen}`);
  m = mark();
  await pick(CF.Client, 'Globex'); await idle(CF.ClientOrders);
  ci = await info(CF.ClientOrders);
  check('2b. Create page: picking Client loads only that client\'s orders', eq(lazyFetches(m), ['Client Orders category Globex']) && eq([...ci.opts].sort(), ['G-2001', 'G-2002']), `${J(lazyFetches(m))} ${J(ci.opts)}`);
  await open();

  // ---------------------------------------------------------------------
  console.log('--- Save without touching the lazy fields');
  m = mark();
  await page.locator('[name=SubmitTicket]:visible').last().click(); await page.waitForTimeout(2500);
  const saved = ticketValues();
  check('3. Saving untouched keeps every value', eq(saved['Client Orders'], ['A-1001']) && eq(saved['Vendor Orders'], ['N-1']) && eq(saved['Big List'].sort(), ['Item 03', 'Item 07']), J(saved));
  check('3. Saving fetched nothing for the Orders fields', !lazyFetches(m).some(f => /Orders/.test(f)), J(fetchesSince(m)));

  // ---------------------------------------------------------------------
  console.log('--- Client -> Client Orders (per-category source)');
  clearCaches([CF.ClientOrders]); await open(); m = mark();
  await pick(CF.Client, 'Globex'); await idle(CF.ClientOrders);
  ci = await info(CF.ClientOrders);
  check('4. Change Client to Globex: exactly one fetch, scoped to Globex', eq(lazyFetches(m), ['Client Orders category Globex']), J(lazyFetches(m)));
  check('4. Client Orders shows only Globex orders; old order cleared', ci.state === 'scoped' && ci.scope === 'Globex' && eq(ci.opts, ['G-2001', 'G-2002']) && eq(ci.selected, []), J(ci));
  check('4. Load did not clear the source cache (Mode=load)', clearsSince(m).length === 0, J(clearsSince(m)));
  await W(CF.ClientOrders).locator('.ts-control').click(); await page.waitForTimeout(300); await shot('2-scoped-globex', CF.ClientOrders); await page.keyboard.press('Escape');

  m = mark(); let req0 = helperRequests;
  await pick(CF.Client, 'Acme'); await idle(CF.ClientOrders);
  await pick(CF.Client, 'Globex'); await idle(CF.ClientOrders);
  ci = await info(CF.ClientOrders);
  check('5. Acme then Globex again: Acme fetched once, Globex served from the source cache', eq(lazyFetches(m), ['Client Orders category Acme']), J(lazyFetches(m)));
  check('5. ...but each change still reloaded the field', helperRequests - req0 === 2 && ci.scope === 'Globex' && eq(ci.opts, ['G-2001', 'G-2002']), `requests=${helperRequests - req0} ${J(ci)}`);

  // rapid changes against a slow source
  clearCaches([CF.ClientOrders]); flag('slow', true);
  m = mark(); req0 = helperRequests;
  await pick(CF.Client, 'Initech');
  await page.waitForTimeout(200);
  const lockedMid = await info(CF.ClientOrders);
  await pick(CF.Client, 'Globex');
  await pick(CF.Client, 'Acme');
  await idle(CF.ClientOrders, 30000);
  flag('slow', false);
  ci = await info(CF.ClientOrders);
  check('6. Field locked while the scoped load runs', lockedMid.busy, J(lockedMid));
  check('6. Rapid Initech -> Globex -> Acme: last choice wins', ci.scope === 'Acme' && eq(ci.opts, ['A-1001', 'A-1002']) && !ci.busy, `${J(ci)} requests=${helperRequests - req0}`);
  check('6. Client still Acme', (await page.locator(`select[name$="CustomField-${CF.Client}-Values"]`).inputValue()) === 'Acme');

  // refresh button on a scoped child: keeps selection, clears only that category
  await pick(CF.ClientOrders, 'A-1002');
  src['Client Orders'].push(o('A-1003', 'Acme'), o('G-2003', 'Globex')); saveSrc();
  m = mark();
  await W(CF.ClientOrders).locator('.refresh-external-cf-button').click(); await idle(CF.ClientOrders);
  ci = await info(CF.ClientOrders);
  check('7. Refresh button: cache cleared for this category only', eq(clearsSince(m), ['Client Orders category Acme']), J(clearsSince(m)));
  check('7. Refresh: refetched Acme only; new A-1003 appears, G-2003 not shown', eq(lazyFetches(m), ['Client Orders category Acme']) && eq([...ci.opts].sort(), ['A-1001', 'A-1002', 'A-1003']), `${J(lazyFetches(m))} ${J(ci.opts)}`);
  check('7. Refresh keeps the unsaved selection A-1002', eq(ci.selected, ['A-1002']), J(ci.selected));

  m = mark();
  await pick(CF.Client, '(no value)'); await idle(CF.ClientOrders);
  ci = await info(CF.ClientOrders);
  check('8. Client set to (no value): Client Orders empty, no fetch', ci.state === 'scoped' && eq(ci.opts, []) && lazyFetches(m).length === 0, `${J(ci)} ${J(lazyFetches(m))}`);

  // ---------------------------------------------------------------------
  console.log('--- Opening a placeholder');
  clearCaches([CF.ClientOrders]); await open(); m = mark();
  await W(CF.ClientOrders).locator('.ts-control').click();
  await idle(CF.ClientOrders); await page.waitForTimeout(400);
  ci = await info(CF.ClientOrders);
  const openedItems = await page.locator('.ts-dropdown:visible .option').allTextContents();
  check('9. Clicking the placeholder loads the saved Client\'s orders (one scoped fetch)', eq(lazyFetches(m), ['Client Orders category Acme']) && ci.state === 'scoped', `${J(lazyFetches(m))} ${ci.state}`);
  check('9. Dropdown re-opens on the loaded list, saved value still selected', eq(openedItems.filter(t => t !== '(no value)'), ['A-1001', 'A-1002', 'A-1003']) && eq(ci.selected, ['A-1001']), `${J(openedItems)} ${J(ci.selected)}`);
  await shot('3-opened-placeholder', CF.ClientOrders); await page.keyboard.press('Escape');

  // ---------------------------------------------------------------------
  console.log('--- Vendor -> Vendor Orders (source without ExternalValuesForCategory)');
  clearCaches([CF.VendorOrders]); await open(); m = mark();
  await pick(CF.Vendor, 'South'); await idle(CF.VendorOrders);
  vi = await info(CF.VendorOrders);
  check('10. Change Vendor to South: one full fetch (fallback), no category', eq(lazyFetches(m), ['Vendor Orders']), J(lazyFetches(m)));
  check('10. Field switches to RT\'s normal cascade, filtered to South', vi.state === 'loaded' && eq(vi.opts, ['S-1']), J(vi));
  m = mark();
  await pick(CF.Vendor, 'North'); await page.waitForTimeout(500);
  vi = await info(CF.VendorOrders);
  check('10. Change back to North: no further fetch, RT filters to North', lazyFetches(m).length === 0 && eq([...vi.opts].sort(), ['N-1', 'N-2']), `${J(lazyFetches(m))} ${J(vi.opts)}`);

  // ---------------------------------------------------------------------
  console.log('--- Visible mode');
  clearCaches([CF.BigList]); await open(); m = mark();
  await page.evaluate(() => window.scrollTo(0, 0)); await page.waitForTimeout(600);
  const offscreen = await W(CF.BigList).evaluate(w => { const r = w.getBoundingClientRect(); return r.top >= innerHeight || r.bottom <= 0; });
  check('11. Big List off screen: not fetched', offscreen && !lazyFetches(m).some(f => /Big List/.test(f)), `offscreen=${offscreen} ${J(lazyFetches(m))}`);
  await W(CF.BigList).evaluate(w => w.scrollIntoView({ block: 'center' }));
  await page.waitForTimeout(400); await idle(CF.BigList);
  bi = await info(CF.BigList);
  check('11. Scrolled into view: one fetch, full list, both saved values still selected', eq(lazyFetches(m).filter(f => /Big List/.test(f)), ['Big List']) && bi.state === 'loaded' && bi.opts.length === 12 && eq(bi.selected.sort(), ['Item 03', 'Item 07']), `${J(lazyFetches(m))} ${J(bi)}`);

  // ---------------------------------------------------------------------
  console.log('--- Failure during a scoped load');
  clearCaches([CF.ClientOrders]); await open(); flag('fail', true);
  m = mark();
  await pick(CF.Client, 'Initech'); await idle(CF.ClientOrders);
  flag('fail', false);
  ci = await info(CF.ClientOrders);
  const warned = await page.locator('text=Unable to refresh values').first().isVisible().catch(() => false);
  check('12. Source fails: field kept (still the placeholder with A-1001), unlocked, warning shown',
    ci.state === 'placeholder' && eq(ci.selected, ['A-1001']) && !ci.busy && warned, `${J(ci)} warned=${warned}`);
  m = mark();
  await pick(CF.Client, 'Globex'); await idle(CF.ClientOrders);
  ci = await info(CF.ClientOrders);
  check('12. After the source recovers, the next parent change loads normally', ci.scope === 'Globex' && ci.opts.includes('G-2003'), J(ci));

  // ---------------------------------------------------------------------
  console.log('--- Inline edit on the Display page, then save');
  clearCaches([CF.ClientOrders]); resetTicket();
  await open(`/Ticket/Display.html?id=${TICKET}`); await page.waitForTimeout(800);
  m = mark();
  const form = page.locator('form.inline-edit', { has: page.locator(`.refresh-external-cf[data-cf-id="${CF.ClientOrders}"]`) });
  const card = page.locator('.titlebox, .card').filter({ has: form }).last();
  await card.locator('.inline-edit-toggle.edit').first().click(); await page.waitForTimeout(800);
  check('13. Opening the inline editor fetched nothing for Client Orders', !lazyFetches(m).some(f => /Client Orders/.test(f)), J(lazyFetches(m)));
  await pick(CF.Client, 'Globex'); await idle(CF.ClientOrders);
  await pick(CF.ClientOrders, 'G-2002');
  await form.locator('[type=submit]').first().click(); await page.waitForTimeout(2500);
  const afterInline = ticketValues();
  check('13. Inline edit: Client=Globex, Client Orders=G-2002 saved; other lazy fields untouched',
    eq(afterInline['Client'], ['Globex']) && eq(afterInline['Client Orders'], ['G-2002']) && eq(afterInline['Vendor Orders'], ['N-1']) && eq(afterInline['Big List'].sort(), ['Item 03', 'Item 07']), J(afterInline));
  check('13. Fetches during inline edit: only Client Orders for Globex', eq(lazyFetches(m), ['Client Orders category Globex']), J(lazyFetches(m)));

  check('No JS errors', errors.length === 0, errors.join(' | '));
  H.done();
  resetTicket();
  await b.close();
})().catch(e => { console.log('CRASH', e.message.split('\n').slice(0, 6).join('\n')); flag('slow', false); flag('fail', false); process.exit(1); });
