// Asset Query Builder: lazy asset CF placeholder, button, values (those
// stored on assets: setup.pl's two, M-100 and M-200), plain value in the
// query.
const H = require('./helper');
const { BASE, CF, J, check } = H;
H.clearCaches([CF.AssetModel]);

(async () => {
  const b = await H.launch();
  const page = await (await b.newContext({ viewport: { width: 1300, height: 1000 } })).newPage();
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  let reqs = []; page.on('request', r => { if (r.url().includes('/Helpers/RefreshExternalCFSearch')) { const q = new URL(r.url()).searchParams; reqs.push(q.get('Mode') + ':' + q.get('Name')); } });
  await H.login(page);
  await page.goto(BASE + '/Search/Build.html?Class=RT::Assets', { referer: BASE + '/' }); await page.waitForLoadState('networkidle'); await page.waitForTimeout(500);

  const name = await page.$$eval(`select[data-rexcf-search-cf="${CF.AssetModel}"]`, s => s.map(x => x.name + ':' + x.getAttribute('data-rexcf-search-state')));
  check('1. Asset builder: lazy asset CF is a placeholder', name.length > 0 && name.every(n => /:placeholder$/.test(n)), J(name));
  const pickerVal = await page.$$eval('form[name=BuildQuery] select[name^=SelectCustomFieldField] option', o => o.map(x => x.value).find(v => /Asset Model/.test(v)));
  const row = page.locator('form[name=BuildQuery] select[name^=SelectCustomFieldField]').first().locator('xpath=ancestor::div[contains(@class,"row")][1]');
  await row.locator('select[name^=SelectCustomFieldField]').evaluate((s, v) => s.tomselect.setValue(v), pickerVal); await page.waitForTimeout(300);
  check('2. Picked: refresh button shown', await row.locator('.rexcf-search-refresh').count() === 1);
  await row.locator('.rt-search-value .ts-control').click(); await page.waitForTimeout(1500);
  const shown = await page.locator('.ts-dropdown:visible .option').allTextContents();
  check('3. First open loads the stored values (not M-300, which no asset has)', reqs.length === 1 && shown.includes('M-100') && shown.includes('M-200') && !shown.includes('M-300'), J({ reqs, shown }));
  await H.screenshot(page, '4-asset-builder', { clip: await row.boundingBox().then(x => ({ x: x.x - 10, y: x.y - 30, width: x.width + 20, height: 230 })) });
  await page.locator('.ts-dropdown:visible .option', { hasText: 'M-200' }).first().click(); await page.waitForTimeout(200);
  reqs = [];
  await row.locator('.rexcf-search-refresh').click(); await page.waitForTimeout(1500);
  const v = await row.locator('.rt-search-value select').evaluate(s => s.tomselect.getValue());
  check('4. Refresh works, keeps selection', J(reqs) === J([`refresh:${pickerVal ? 'ValueOf' + pickerVal : ''}`]) && v === 'M-200', J({ reqs, v }));
  await page.locator('form[name=BuildQuery] [name=AddClause]').first().evaluate(b => b.click()); await page.waitForLoadState('networkidle'); await page.waitForTimeout(500);
  const q = await page.locator('[name=Query]').first().evaluate(e => e.value ?? e.textContent).catch(() => '');
  check('5. Query gets the name', /Asset Model\}' = 'M-200'/.test(q), J(q));
  check('No JS errors', errors.length === 0, errors.join(' | '));
  H.done();
  await b.close();
})().catch(H.crash);
