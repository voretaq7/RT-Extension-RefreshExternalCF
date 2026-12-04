// Query Builder: refresh buttons, lazy fields loading on first open, one
// refresh updating every copy of a field; labels are the plain names, as RT
// shows them. The lists are the values stored in RT, looked up in the source
// by name (search-names.js covers that in detail).
const H = require('./helper');
const { BASE, J, eq, check, flag, clearCaches, fetchesSince, TICKET2, setCF } = H;
const LAZY = ['Client Orders', 'Vendor Orders', 'Big List', 'Clients Orders', 'Account Orders'];
const BUILD = '/Search/Build.html?Query=' + encodeURIComponent("Queue = 'General'");
const mark = () => { clearCaches(); return H.mark(); };
const fetched = m => fetchesSince(m);
const srcOrig = H.readSrc();
// Test data: Client Orders with descriptions (shown only as plain names here:
// labelling is RT-Extension-CFValueDescriptions' job).
const base = JSON.parse(JSON.stringify(srcOrig));
base['Client Orders'] = [['A-1001', 'Acme order one', 'Acme'], ['A-1002', null, 'Acme'], ['G-2001', 'Globex order one', 'Globex'], ['I-3001', null, 'Initech']]
  .map(([name, description, category]) => Object.assign({ name, category }, description ? { description } : {}));
base['Customer'] = ['Acme', 'Globex'];
base['Orders'] = [{ name: 'A-1', category: 'Acme', description: 'Acme first' }, { name: 'X-1', category: 'Acme', description: 'Acme flavour of X-1' }, { name: 'G-1', category: 'Globex' }, { name: 'X-1', category: 'Globex', description: 'Globex flavour of X-1' }];
H.writeSrc(base);
// Stored values. Other suites change the main ticket's, so set the ones checked here.
setCF(H.TICKET, 'Orders', ['X-1']);
setCF(H.TICKET, 'Client Orders', ['A-1001']);
setCF(H.TICKET, 'Big List', ['Item 03', 'Item 07']);
setCF(TICKET2, 'Orders', ['A-1']);
setCF(TICKET2, 'Client Orders', ['G-2001']);
setCF(TICKET2, 'Big List', ['Item 05', 'Item 09', 'Item 11']);
const items = v => v.opts.filter(o => /^Item/.test(o));

(async () => {
  const b = await H.launch();
  const page = await (await b.newContext({ viewport: { width: 1300, height: 1000 } })).newPage();
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  let reqs = []; page.on('request', r => { if (r.url().includes('/Helpers/RefreshExternalCFSearch')) { const q = new URL(r.url()).searchParams; reqs.push(q.get('Mode') + ':' + q.get('Name')); } });
  await H.login(page);

  const rowN = n => page.locator('form[name=BuildQuery] select[name^=SelectCustomFieldField]').nth(n).locator('xpath=ancestor::div[contains(@class,"row")][1]');
  const pick = async (n, field) => { await rowN(n).locator('select[name^=SelectCustomFieldField]').evaluate((s, f) => s.tomselect.setValue(f), `CF.{${field}}`); await page.waitForTimeout(300); };
  const val = n => rowN(n).locator('.rt-search-value select').evaluate(s => ({ state: s.getAttribute('data-rexcf-search-state'), open: s.tomselect && s.tomselect.isOpen, value: s.tomselect ? s.tomselect.getValue() : s.value,
    opts: [...s.options].map(o => o.value), labels: [...s.options].map(o => o.textContent.trim()), button: !!s.parentNode.querySelector('.rexcf-search-refresh') }));

  // --- page build -------------------------------------------------------------
  let m = mark();
  await page.goto(BASE + BUILD, { referer: BASE + '/' }); await page.waitForLoadState('networkidle'); await page.waitForTimeout(500);
  let f = fetched(m);
  check('1. Building the page fetches no lazy field', !f.some(n => LAZY.includes(n)), J(f));
  check('1. Building the page never fetches a field\'s whole list', !f.some(n => !/ names /.test(n)), J(f));
  check('1. Non-lazy external fields look up their stored names with the page', f.includes('Orders names A-1, X-1') && f.some(x => /^Department names /.test(x)), J(f));
  const ph = await page.$$eval('select[data-rexcf-search-state=placeholder]', s => s.map(x => x.name));
  check('1. Lazy fields are placeholders', LAZY.every(n => ph.includes(`ValueOfCF.{${n}}`)), J(ph));

  // --- non-lazy field: button + descriptions -------------------------------------
  await pick(0, 'Orders');
  let v = await val(0);
  check('2. Non-lazy external field: refresh button next to it', v.button && v.state === 'loaded', J(v));
  check('2. Lists the stored values (A-1, X-1: X-1 once, though the source has it twice), not the source\'s others', eq(v.opts.slice(2), ['A-1', 'X-1']), J(v.opts));
  check('2. Labels are the plain names, as RT shows them', eq(v.labels.slice(2), v.opts.slice(2)), J(v.labels));
  await pick(0, 'Priority Level');
  v = await val(0);
  check('2. Internal (non-external) Select field: no button', !v.button && v.labels.includes('Low') && v.opts.includes('Low'), J(v));

  // --- lazy: first open ---------------------------------------------------------
  await pick(0, 'Client Orders');
  v = await val(0);
  check('3. Lazy field: placeholder with a button', v.state === 'placeholder' && v.button && J(v.opts) === J(['', 'NULL']), J(v));
  m = mark(); reqs = [];
  await rowN(0).locator('.rt-search-value .ts-control').click(); await page.waitForTimeout(1500);
  v = await val(0); f = fetched(m);
  check('3. First open: one load, one lookup of the stored names, dropdown opens', J(reqs) === J(['load:ValueOfCF.{Client Orders}']) && J(f) === J(['Client Orders names A-1001, G-2001']) && v.open && v.state === 'loaded' && v.button, J({ reqs, f, v }));
  const shown = await page.locator('.ts-dropdown:visible .option').allTextContents();
  check('3. Dropdown shows the stored values only', shown.includes('A-1001') && shown.includes('G-2001') && !shown.includes('A-1002'), J(shown));
  await H.screenshot(page, 'search-client-orders-open', { clip: await rowN(0).boundingBox().then(x => ({ x: x.x - 10, y: x.y - 60, width: x.width + 20, height: 330 })) });
  await page.locator('.ts-dropdown:visible .option', { hasText: 'A-1001' }).first().click(); await page.waitForTimeout(200);

  // --- same field twice, then refresh -------------------------------------------
  await pick(1, 'Big List');
  await rowN(1).locator('.rt-search-value .ts-control').click(); await page.waitForTimeout(1200);
  await page.locator('.ts-dropdown:visible .option', { hasText: 'Item 05' }).first().click(); await page.waitForTimeout(200);
  await pick(2, 'Big List');
  m = mark(); reqs = [];
  await rowN(2).locator('.rt-search-value .ts-control').click(); await page.waitForTimeout(800);
  v = await val(2);
  check('4. Same field in another row: button, no new request', v.button && reqs.length === 0 && v.state === 'loaded' && eq(items(v), ['Item 03', 'Item 05', 'Item 07', 'Item 09', 'Item 11']), J({ reqs, v }));
  await page.locator('.ts-dropdown:visible .option', { hasText: 'Item 09' }).first().click(); await page.waitForTimeout(200);

  const src = JSON.parse(JSON.stringify(base)); src['Big List'].push({ name: 'Item 13', description: 'Added at the source' }); H.writeSrc(src);
  setCF(TICKET2, 'Big List', ['Item 05', 'Item 09', 'Item 11', 'Item 13']);
  m = H.mark(); reqs = [];
  flag('slow', true);   // source takes 4s
  await rowN(2).locator('.rexcf-search-refresh').click();
  await page.waitForTimeout(800);
  await H.screenshot(page, 'search-refreshing', { clip: await rowN(0).boundingBox().then(x => ({ x: x.x - 10, y: x.y - 60, width: x.width + 20, height: 230 })) });
  const busy = await rowN(1).locator('.rt-search-value').evaluate(b => b.classList.contains('refresh-external-cf-busy'));
  await page.waitForTimeout(4500); flag('slow', false);
  const r1 = await val(1), r2 = await val(2);
  const hiddenState = await page.locator('select[name="ValueOfCF.{Big List}"]').first().getAttribute('data-rexcf-search-state');
  check('5. Refresh: one request (refresh mode)', J(reqs) === J(['refresh:ValueOfCF.{Big List}']), J(reqs));
  check('5. Both copies locked while it runs', busy);
  check('5. Both copies updated with the newly stored value', r1.opts.includes('Item 13') && r2.opts.includes('Item 13'), J([r1.opts.length, r2.opts.length]));
  check('5. Each copy keeps its own selection; buttons back', r1.value === 'Item 05' && r2.value === 'Item 09' && r1.button && r2.button, J([r1.value, r2.value]));
  check('5. Hidden template row stays a placeholder', hiddenState === 'placeholder', hiddenState);
  await H.screenshot(page, 'search-builder-rows', { clip: await rowN(0).boundingBox().then(x => ({ x: x.x - 10, y: x.y - 60, width: x.width + 20, height: 230 })) });

  // --- keyboard focus -----------------------------------------------------------
  await pick(1, 'Vendor Orders');
  m = mark(); reqs = [];
  await rowN(1).locator('.rt-search-value').evaluate(b => b.querySelector('.ts-control').dispatchEvent(new FocusEvent('focusin', { bubbles: true })));
  await page.waitForTimeout(1200);
  v = await val(1);
  check('6. Focus loads the list too', v.state === 'loaded' && J(reqs) === J(['load:ValueOfCF.{Vendor Orders}']) && v.opts.includes('N-1'), J({ reqs, v }));

  // --- query ----------------------------------------------------------------------
  await pick(1, 'Clients'); // unrelated; leave row 1 without a value
  await page.locator('form[name=BuildQuery] [name=AddClause]').first().evaluate(b => b.click()); await page.waitForLoadState('networkidle'); await page.waitForTimeout(500);
  const q = await page.locator('[name=Query]').first().evaluate(e => e.value ?? e.textContent).catch(() => '');
  check('7. Query gets plain names', /'CF\.\{Client Orders\}' = 'A-1001'/.test(q) && /'CF\.\{Big List\}' = 'Item 09'/.test(q) && !/\(/.test(q.replace(/^[^']*/, '')), J(q));
  await H.screenshot(page, 'search-query');

  // --- failure ------------------------------------------------------------------
  await page.goto(BASE + BUILD, { referer: BASE + '/' }); await page.waitForLoadState('networkidle');
  await page.route('**/Helpers/RefreshExternalCFSearch*', r => r.fulfill({ status: 500, body: 'boom' }), { times: 2 });
  await pick(0, 'Big List');
  await rowN(0).locator('.rt-search-value .ts-control').click(); await page.waitForTimeout(800);
  v = await val(0);
  check('8. Failed first load: placeholder kept, usable', v.state === 'placeholder' && !(await rowN(0).locator('select[data-rexcf-search-cf]').evaluate(s => s.tomselect.isLocked)), J(v));
  await rowN(0).locator('.rexcf-search-refresh').click(); await page.waitForTimeout(800);
  const unlocked = await rowN(0).locator('.rexcf-search-refresh').evaluate(b => !b.disabled && !b.classList.contains('htmx-request'));
  check('8. Failed refresh: button and field usable again', unlocked && v.state === 'placeholder');
  await page.keyboard.press('Escape'); await page.waitForTimeout(200);
  await rowN(0).locator('.rt-search-value .ts-control').click(); await page.waitForTimeout(1200);
  v = await val(0);
  check('8. Next open loads', v.state === 'loaded' && items(v).length === 6, J(v.opts));

  H.writeSrc(srcOrig);
  setCF(TICKET2, 'Client Orders', []);
  check('No JS errors', errors.length === 0, errors.join(' | '));
  H.done();
  await b.close();
})().catch(e => { H.writeSrc(srcOrig); flag('slow', false); H.crash(e); });
