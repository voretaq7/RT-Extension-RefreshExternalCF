// Query Builder: values stored on tickets but no longer in the source
// ("Not in <SourceDescription>" group), type-ahead filtering, typed values,
// matches / doesn't match operators, refresh re-reading stored values.
const H = require('./helper');
const { BASE, J, check, TICKET, TICKET2, setCF } = H;
const BUILD = '/Search/Build.html?Query=' + encodeURIComponent("Queue = 'General'");
const GROUP = 'Not in RefreshExternalCF test source (JSON file)';
const count = sql => +H.perl('my $t=RT::Tickets->new(RT->SystemUser); $t->FromSQL($ENV{Q}); print $t->Count', { Q: sql });

const src = H.readSrc();
src['Customer'] = ['Acme', 'Globex'];
src['Orders'] = [{ name: 'A-1', category: 'Acme', description: 'Acme first' }, { name: 'X-1', category: 'Acme', description: 'Acme flavour of X-1' }, { name: 'G-1', category: 'Globex' }, { name: 'X-1', category: 'Globex', description: 'Globex flavour of X-1' }];
H.writeSrc(src);
H.clearCaches();
// Second ticket: a historical value (set, then removed), then the current ones.
setCF(TICKET2, 'Big List', ['Gone 77']);
setCF(TICKET2, 'Big List', ['Retired 99', 'Item 03', 'Old & <weird>']);
setCF(TICKET2, 'Orders', ['OLD-1']);
setCF(TICKET, 'Orders', ['X-1']);

(async () => {
  const b = await H.launch();
  const page = await (await b.newContext({ viewport: { width: 1300, height: 1000 } })).newPage();
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  let reqs = []; page.on('request', r => { if (r.url().includes('/Helpers/RefreshExternalCFSearch')) { const q = new URL(r.url()).searchParams; reqs.push(q.get('Mode') + ':' + q.get('Name')); } });
  await H.login(page);
  await page.goto(BASE + BUILD, { referer: BASE + '/' }); await page.waitForLoadState('networkidle'); await page.waitForTimeout(500);

  const groups = sel => page.locator(sel).first().evaluate(s => ({
    source: [...s.options].filter(o => !o.parentNode.matches('optgroup')).map(o => o.value),
    group: [...s.querySelectorAll('optgroup')].map(g => ({ label: g.label, values: [...g.querySelectorAll('option')].map(o => o.value) })) }));

  // --- non-lazy: stored values with the page ---------------------------------------
  const ord = await groups('select[name="ValueOfCF.{Orders}"]');
  check('1. Non-lazy (Orders): group built with the page, named after SourceDescription', J(ord.group) === J([{ label: GROUP, values: ['OLD-1'] }]), J(ord));
  check('1. A stored value the source still returns (X-1) is not in the group', ord.source.includes('X-1') && !ord.group[0].values.includes('X-1'));

  // --- lazy: after first open ------------------------------------------------------
  const rowN = n => page.locator('form[name=BuildQuery] select[name^=SelectCustomFieldField]').nth(n).locator('xpath=ancestor::div[contains(@class,"row")][1]');
  const pick = async (n, field) => { await rowN(n).locator('select[name^=SelectCustomFieldField]').evaluate((s, f) => s.tomselect.setValue(f), `CF.{${field}}`); await page.waitForTimeout(300); };
  const ops = await page.locator('select[name="CF.{Big List}Op"]').first().evaluate(s => Object.values(s.tomselect.options).sort((a, b) => a.$order - b.$order).map(o => o.value + '=' + o.text));
  check('2. Operators: is, isn\'t, matches, doesn\'t match', J(ops) === J(['==is', "!==isn't", 'LIKE=matches', "NOT LIKE=doesn't match"]), J(ops));
  check('2. Lazy placeholder has no group yet', (await groups('select[name="ValueOfCF.{Big List}"]')).group.length === 0);

  await pick(0, 'Big List');
  const rowOps = await rowN(0).locator('.rt-search-operator select').evaluate(s => Object.values(s.tomselect.options).sort((a, b) => a.$order - b.$order).map(o => o.value));
  check('2. Picked row gets the four operators', J(rowOps) === J(['=', '!=', 'LIKE', 'NOT LIKE']), J(rowOps));
  reqs = [];
  await rowN(0).locator('.rt-search-value .ts-control').click(); await page.waitForTimeout(1500);
  const bl = await rowN(0).locator('.rt-search-value select').evaluate(s => ({
    source: [...s.options].filter(o => !o.parentNode.matches('optgroup')).map(o => o.value),
    group: [...s.querySelectorAll('optgroup')].map(g => ({ label: g.label, values: [...g.querySelectorAll('option')].map(o => o.value) })) }));
  check('3. After first open: group holds only values not in the source (current ones, no history)',
    J(bl.group) === J([{ label: GROUP, values: ['Old & <weird>', 'Retired 99'] }]), J(bl.group));
  check('3. Stored values the source has listed above (Item 03, Item 07)', J(bl.source.filter(v => /^Item/.test(v))) === J(['Item 03', 'Item 07']), J(bl.source));
  const dd = await page.locator('.ts-dropdown:visible .ts-dropdown-content').evaluate(c => [...c.querySelectorAll('.optgroup-header, .option')].map(e => (e.classList.contains('optgroup-header') ? '# ' : '') + e.textContent.trim()));
  check('3. Dropdown: source values, then the group header and its values, last', dd.slice(-3).join('|') === `# ${GROUP}|Old & <weird>|Retired 99` && dd.includes('Item 07'), J(dd.slice(-4)));
  await page.locator('.ts-dropdown:visible .ts-dropdown-content').evaluate(c => { c.scrollTop = c.scrollHeight; c.dispatchEvent(new Event('scroll')); }); await page.waitForTimeout(300);
  await H.screenshot(page, '5-not-in-source', { clip: await rowN(0).boundingBox().then(x => ({ x: x.x - 10, y: x.y - 60, width: x.width + 340, height: 420 })) });

  // --- type-ahead ------------------------------------------------------------------
  const input = page.locator('.ts-dropdown:visible .dropdown-input');
  check('4. Search box present', await input.count() === 1);
  reqs = [];
  await input.fill('7'); await page.waitForTimeout(400);
  const f9 = await page.locator('.ts-dropdown:visible .ts-dropdown-content').evaluate(c => [...c.querySelectorAll('.optgroup-header, .option')].map(e => (e.classList.contains('optgroup-header') ? '# ' : '') + e.textContent.trim()));
  check('4. Typing filters the loaded list; no request', J(f9) === J(['Item 07']) && reqs.length === 0, J(f9));
  await input.fill('e'); await page.waitForTimeout(400);
  const fe = await page.locator('.ts-dropdown:visible .ts-dropdown-content').evaluate(c => [...c.querySelectorAll('.optgroup-header, .option')].map(e => (e.classList.contains('optgroup-header') ? '# ' : '') + e.textContent.trim()));
  const gi = fe.indexOf(`# ${GROUP}`);
  check('4. ... the group stays last', gi > 0 && fe.indexOf('Item 03') < gi && fe.indexOf('Item 07') < gi
    && J(fe.slice(gi + 1).sort()) === J(['Old & <weird>', 'Retired 99']) && reqs.length === 0, J(fe));
  await H.screenshot(page, '6-type-ahead', { clip: await rowN(0).boundingBox().then(x => ({ x: x.x - 10, y: x.y - 60, width: x.width + 340, height: 260 })) });
  await input.fill('retired'); await page.waitForTimeout(300);
  await page.locator('.ts-dropdown:visible .option', { hasText: 'Retired 99' }).first().click(); await page.waitForTimeout(200);

  // --- typed value with "matches" ----------------------------------------------------
  await pick(1, 'Big List');
  await rowN(1).locator('.rt-search-operator select').evaluate(s => s.tomselect ? s.tomselect.setValue('LIKE') : (s.value = 'LIKE'));
  await rowN(1).locator('.rt-search-value .ts-control').click(); await page.waitForTimeout(600);
  await page.locator('.ts-dropdown:visible .dropdown-input').fill('Retir'); await page.waitForTimeout(300);
  const create = await page.locator('.ts-dropdown:visible .create').count();
  await H.screenshot(page, '7-typed', { clip: await rowN(1).boundingBox().then(x => ({ x: x.x - 10, y: x.y - 200, width: x.width + 340, height: 300 })) });
  await page.keyboard.press('Enter'); await page.waitForTimeout(300);
  const typed = await rowN(1).locator('.rt-search-value select').evaluate(s => s.tomselect.getValue());
  check('5. A value not in the list can be typed', create === 1 && typed === 'Retir', J({ create, typed }));

  // --- refresh re-reads stored values -------------------------------------------------
  await pick(2, 'Big List');
  await rowN(2).locator('.rt-search-value .ts-control').click(); await page.waitForTimeout(600); await page.keyboard.press('Escape');
  setCF(TICKET2, 'Big List', ['Retired 99', 'Item 03', 'Old & <weird>', 'Retired 100']);
  reqs = [];
  await rowN(2).locator('.rt-search-value .ts-control').click(); await page.waitForTimeout(600); await page.keyboard.press('Escape');
  const before = await rowN(2).locator('.rt-search-value select').evaluate(s => [...s.querySelectorAll('optgroup option')].map(o => o.value));
  check('6. Reopening does not re-query', reqs.length === 0 && J(before) === J(['Old & <weird>', 'Retired 99']), J({ reqs, before }));
  await rowN(2).locator('.rexcf-search-refresh').click(); await page.waitForTimeout(1500);
  const after = await rowN(0).locator('.rt-search-value select').evaluate(s => ({ v: s.tomselect.getValue(), g: [...s.querySelectorAll('optgroup option')].map(o => o.value) }));
  const typedAfter = await rowN(1).locator('.rt-search-value select').evaluate(s => s.tomselect.getValue());
  check('6. Refresh re-reads stored values (all loaded copies)', J(reqs) === J(['refresh:ValueOfCF.{Big List}']) && after.g.includes('Retired 100'), J({ reqs, after }));
  check('6. Selections survive the refresh (picked and typed)', after.v === 'Retired 99' && typedAfter === 'Retir', J([after.v, typedAfter]));

  // --- query ----------------------------------------------------------------------
  await rowN(2).locator('select[name^=SelectCustomFieldField]').evaluate(s => s.tomselect.setValue('')); await page.waitForTimeout(200);
  await page.locator('form[name=BuildQuery] [name=AddClause]').first().evaluate(b => b.click()); await page.waitForLoadState('networkidle'); await page.waitForTimeout(500);
  const q = await page.locator('[name=Query]').first().evaluate(e => e.value ?? e.textContent).catch(() => '');
  check('7. Query: stored value and typed "matches"', /'CF\.\{Big List\}' = 'Retired 99'/.test(q) && /'CF\.\{Big List\}' LIKE 'Retir'/.test(q), J(q));
  const n1 = count(`'CF.{Big List}' = 'Retired 99'`), n2 = count(`'CF.{Big List}' LIKE 'Retir'`), n3 = count(`'CF.{Big List}' NOT LIKE 'Retir' AND id = ${TICKET2}`);
  check('7. They find the ticket (= 1, LIKE 1, NOT LIKE excludes it)', n1 === 1 && n2 === 1 && n3 === 0, J([n1, n2, n3]));
  await H.screenshot(page, '8-query');

  // --- short list still has a search box ---------------------------------------------
  await pick(0, 'Vendor Orders');
  await rowN(0).locator('.rt-search-value .ts-control').click(); await page.waitForTimeout(1200);
  check('8. Short list (Vendor Orders) also gets a search box', await page.locator('.ts-dropdown:visible .dropdown-input').count() === 1);

  check('No JS errors', errors.length === 0, errors.join(' | '));
  H.done();
  await b.close();
})().catch(H.crash);
