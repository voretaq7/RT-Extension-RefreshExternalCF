// RefreshExternalCF shows what stock RT shows: plain names, no labels of its
// own (labelling is RT-Extension-CFValueDescriptions' job).
//   A. stock RT (RefreshExternalCF off): snapshot of every Select CF's options
//      on ticket Jumbo edit and the Query Builder
//   B. RefreshExternalCF on: the same fields must match A exactly (lazy ones
//      once loaded), one-category lists and refreshes show plain names, and no
//      description markup appears anywhere.
// Needs RT_RESTART: it switches the extension off and on (in the config file
// setup.pl writes), restarting RT each time, and leaves it on.
const H = require('./helper');
const { BASE, CF, J, eq, check, rtCoreHistoryRace, LAZY_IDS: LAZY } = H;

// Descriptions on everything, so a stray label would show.
const src = H.readSrc();
Object.assign(src, {
  'Department': [{ name: 'Engineering', description: 'R&D team', rank: 1 }, { name: 'Finance', rank: 2 }, { name: 'Sales', description: 'Field sales' }, { name: 'Legal' }],
  'Client': ['Acme', 'Globex', 'Initech'],
  'Client Orders': [{ name: 'A-1001', description: 'Acme one', category: 'Acme' }, { name: 'G-2001', description: 'Globex one', category: 'Globex' }, { name: 'G-2002', description: 'Globex two', category: 'Globex' }, { name: 'I-3001', category: 'Initech' }],
});
H.writeSrc(src);
function plugin(on) {
  H.setup('--config', on ? '' : '--no-plugin');
  H.clearCaches(); H.resetTicket();
  H.restart();
}

(async () => {
  const b = await H.launch();
  let page, errors;
  const login = async () => {
    page = await (await b.newContext({ viewport: { width: 1300, height: 900 } })).newPage(); errors = [];
    page.on('pageerror', e => { if (!rtCoreHistoryRace(e)) errors.push(e.message); });
    await H.login(page);
  };
  const open = async path => { await page.goto(BASE + path, { referer: BASE + '/' }); await page.waitForLoadState('networkidle'); await page.waitForTimeout(700); };
  // Every Select CF's edit widget on the page: id -> sorted [value, text, title, data-description]
  // (lists/checkboxes: the labels). Sorted: TomSelect moves the selected option.
  const snapEdit = () => page.evaluate(() => {
    const out = {};
    for (const s of document.querySelectorAll('select[name*="CustomField-"]:not([name$="-Complete"]):not([name$="-Magic"])')) {
      const id = (s.name.match(/CustomField-(\d+)-Values?$/) || [])[1]; if (!id || out[id]) continue;
      out[id] = [...s.options].map(o => [o.value, o.textContent.trim(), o.getAttribute('title'), o.dataset.description ?? null]).sort((a, c) => (a[0] + a[1]).localeCompare(c[0] + c[1]));
    }
    for (const i of document.querySelectorAll('input.form-check-input[name*="CustomField-"]')) {
      const id = (i.name.match(/CustomField-(\d+)-Values?$/) || i.id.match(/CustomField-(\d+)-Values?-Display$/) || [])[1]; if (!id) continue;
      const l = document.querySelector(`label[for="${CSS.escape(i.id)}"]`);
      (out['L' + id] ||= []).push([i.value, l ? l.innerHTML.trim() : null, l && l.getAttribute('title'), i.dataset.description ?? null]);
    }
    return out;
  });
  // Query Builder: CF value dropdowns by CF id, source options only (not RefreshExternalCF's "Not in ..." group).
  const snapSearch = () => page.evaluate(() => {
    const out = {};
    for (const s of document.querySelectorAll('select[name^="ValueOfCF"], select[name^="ValueOf\'CF"], select[data-rexcf-search-cf]')) {
      const id = s.dataset.rexcfSearchCf || (s.closest('[data-cf-id]') || {}).dataset?.cfId || s.name; if (out[id]) continue;
      out[id] = [...s.options].filter(o => !o.closest('[data-rexcf-not-in-source]') && o.value !== '' && o.value !== 'NULL')
        .map(o => [o.value, o.textContent.trim(), o.getAttribute('title'), o.dataset.description ?? null]).sort((a, c) => a[0].localeCompare(c[0]));
    }
    return out;
  });
  const qbByName = () => page.evaluate(() => Object.fromEntries([...document.querySelectorAll('select')].filter(s => /^ValueOf/.test(s.name))
    .map(s => [s.name, [...s.options].filter(o => !o.closest('[data-rexcf-not-in-source]') && o.value !== '' && o.value !== 'NULL')
      .map(o => [o.value, o.textContent.trim(), o.getAttribute('title'), o.dataset.description ?? null]).sort((a, c) => a[0].localeCompare(c[0]))])));

  // ------------------------------------------------------------ A. stock RT
  plugin(false);
  await login();
  await open(`/Ticket/ModifyAll.html?id=${H.TICKET}`);
  const stockEdit = await snapEdit();
  await open('/Search/Build.html?Query=' + encodeURIComponent("Queue = 'General'"));
  const stockQB = await qbByName();
  check('A. stock RT snapshot taken', Object.keys(stockEdit).length > 10 && Object.keys(stockQB).length > 5, `${Object.keys(stockEdit).length} edit widgets, ${Object.keys(stockQB).length} search dropdowns`);
  check('A. stock RT shows plain names (sanity)', stockEdit[CF.Department].some(r => r[1] === 'Engineering') && !stockEdit[CF.Department].some(r => /R&D team/.test(r[1])), J(stockEdit[CF.Department]));

  // ------------------------------------------------------------ B. RefreshExternalCF only
  plugin(true);
  await login();
  await open(`/Ticket/ModifyAll.html?id=${H.TICKET}`);
  const wrappers = await page.$$eval('.refresh-external-cf', ws => ws.map(w => w.dataset.cfId));
  check('B1. RefreshExternalCF is active (refresh wrappers present)', wrappers.includes(String(CF.Department)) && wrappers.includes(String(CF.ClientOrders)), J(wrappers));
  let edit = await snapEdit();
  const diffs = Object.keys(stockEdit).filter(k => !LAZY.includes(+k) && !eq(stockEdit[k], edit[k]));
  check('B2. every non-lazy field (selects, lists, checkboxes) is exactly as stock RT draws it', diffs.length === 0, J(diffs.map(k => [k, stockEdit[k], edit[k]])));
  const lazyPh = LAZY.filter(id => edit[id]).map(id => [id, edit[id].filter(r => r[0]).map(r => r.slice(1).join('|'))]);
  check('B3. lazy placeholders: plain current values only', lazyPh.every(([, rows]) => rows.every(r => !/\|[^|]/.test(r.replace(/^[^|]*/, '')))), J(lazyPh));

  // One-category list: pick a parent value -> ExternalValuesForCategories
  await page.locator(`.refresh-external-cf[data-cf-id="${CF.Client}"] .ts-control`).first().click();
  await page.locator('.ts-dropdown:visible .option', { hasText: 'Globex' }).first().click();
  await page.waitForFunction(id => { const w = document.querySelector(`.refresh-external-cf[data-cf-id="${id}"]`); return w && w.dataset.lazyState === 'scoped' && !w.classList.contains('refresh-external-cf-busy'); }, CF.ClientOrders, { timeout: 20000 });
  await page.waitForTimeout(400);
  edit = await snapEdit();
  check('B4. one-category list: plain names, no title/data-description', eq(edit[CF.ClientOrders].filter(r => r[0]), [['G-2001', 'G-2001', null, null], ['G-2002', 'G-2002', null, null]]), J(edit[CF.ClientOrders]));

  // Visible-mode lazy field loads in full: same as stock
  await page.locator(`.refresh-external-cf[data-cf-id="${CF.BigList}"]`).first().scrollIntoViewIfNeeded();
  await page.waitForFunction(id => { const w = document.querySelector(`.refresh-external-cf[data-cf-id="${id}"]`); return w && w.dataset.lazyState === 'loaded' && !w.classList.contains('refresh-external-cf-busy'); }, CF.BigList, { timeout: 20000 });
  await page.waitForTimeout(400);
  edit = await snapEdit();
  check('B5. lazy field once fully loaded: exactly as stock RT', eq(stockEdit[CF.BigList], edit[CF.BigList]), J([stockEdit[CF.BigList]?.slice(0, 3), edit[CF.BigList]?.slice(0, 3)]));

  // Refresh button: re-rendered field still plain
  await page.locator(`.refresh-external-cf[data-cf-id="${CF.Department}"] .refresh-external-cf-button`).first().click();
  await page.waitForFunction(id => { const w = document.querySelector(`.refresh-external-cf[data-cf-id="${id}"]`); return w && !w.classList.contains('refresh-external-cf-busy') && !w._rexcfInFlight; }, CF.Department, { timeout: 20000 });
  await page.waitForTimeout(500);
  edit = await snapEdit();
  check('B6. after a refresh: exactly as stock RT', eq(stockEdit[CF.Department], edit[CF.Department]), J(edit[CF.Department]));
  check('B7. no description markup anywhere on the page', (await page.locator('.cfvd-description, [data-description]').count()) === 0);

  // Query Builder
  await open('/Search/Build.html?Query=' + encodeURIComponent("Queue = 'General'"));
  let qb = await qbByName();
  // RefreshExternalCF lists only the values stored in RT (that the source has): each
  // option must be stock RT's, as stock RT draws it.
  const inStock = (n, rows) => rows.every(r => (stockQB[n] || []).some(x => eq(x, r)));
  const qbDiff = Object.keys(stockQB).filter(n => qb[n] && qb[n].length && !inStock(n, qb[n]));
  check('B8. Query Builder: loaded dropdowns list a subset of stock RT\'s options, drawn the same (plain)', qbDiff.length === 0 && Object.keys(qb).length > 0, J(qbDiff.map(n => [n, stockQB[n], qb[n]])));
  // a lazy one, opened
  const lazySel = page.locator(`select[data-rexcf-search-cf="${CF.ClientOrders}"]`).first();
  const lazyName = await lazySel.getAttribute('name');
  await lazySel.evaluate(s => s.parentElement.querySelector('.ts-control')?.dispatchEvent(new FocusEvent('focusin', { bubbles: true })));
  await page.waitForFunction(id => { const s = document.querySelector(`select[data-rexcf-search-cf="${id}"]`); return s && s.dataset.rexcfSearchState === 'loaded'; }, CF.ClientOrders, { timeout: 20000 }).catch(() => {});
  await page.waitForTimeout(500);
  qb = await qbByName();
  check('B9. Query Builder lazy field once opened: stock RT\'s plain options, those stored in RT', qb[lazyName] && qb[lazyName].length > 0 && inStock(lazyName, qb[lazyName]), J([lazyName, stockQB[lazyName], qb[lazyName]]));
  check('B10. no description markup on the Query Builder', (await page.locator('[data-description]').count()) === 0);
  check('B11. no JS errors', errors.length === 0, J(errors));

  H.done();
  await b.close();
})().catch(e => { try { plugin(true); } catch (x) {} H.crash(e); });
