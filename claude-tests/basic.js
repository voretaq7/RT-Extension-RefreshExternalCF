// The basics: a refresh button per external Select field; a page reload
// keeps showing the source's cached list; the button fetches the new list,
// keeps the unsaved selection, and only that field changes; the form still
// saves.
const H = require('./helper');
const { BASE, CF, TICKET, check, eq, J } = H;

const src = H.readSrc();
Object.assign(src, { 'Department': ['Engineering', 'Finance', 'Sales'], 'Cost Center': ['CC-100', 'CC-200'] });
H.writeSrc(src);
H.clearCaches([CF.Department, CF.CostCenter]);
H.setCF(TICKET, 'Department', []); H.setCF(TICKET, 'Cost Center', ['CC-100']);

(async () => {
  const b = await H.launch();
  const page = await (await b.newContext({ viewport: { width: 1100, height: 900 } })).newPage();
  const errors = []; page.on('pageerror', e => { if (!H.rtCoreHistoryRace(e)) errors.push(e.message); });
  await H.login(page);
  const open = async () => { await page.goto(`${BASE}/Ticket/ModifyAll.html?id=${TICKET}`, { referer: BASE + '/' }); await page.waitForSelector('.refresh-external-cf-button'); };
  const W = id => page.locator(`.refresh-external-cf[data-cf-id="${id}"]`);
  // sorted: TomSelect moves the selected option within the <select>
  const opts = id => page.locator(`select[name$="CustomField-${id}-Values"] option`).evaluateAll(os => os.map(o => o.value).filter(Boolean).sort());
  const refresh = async id => { const r = page.waitForResponse(r => r.url().includes('/Helpers/RefreshExternalCF')); await W(id).locator('.refresh-external-cf-button').click(); await r;
    await page.waitForSelector(`.refresh-external-cf[data-cf-id="${id}"] select.tomselected`); await page.waitForTimeout(400); };

  await open();
  const buttons = await page.$$eval('.refresh-external-cf', ws => ws.map(w => +w.dataset.cfId));
  check('1. A refresh button for each external Select field', [CF.Department, CF.CostCenter, CF.Client, CF.ClientOrders].every(id => buttons.includes(id)) && !buttons.includes(CF.PriorityLevel), J(buttons));
  check('1. Department shows the source\'s list', eq(await opts(CF.Department), ['Engineering', 'Finance', 'Sales']), J(await opts(CF.Department)));

  // The source changes; a reload still shows the cached list.
  Object.assign(src, { 'Department': ['Engineering', 'Finance', 'Legal', 'Sales', 'Support'], 'Cost Center': ['CC-100', 'CC-200', 'CC-300'] });
  H.writeSrc(src);
  await open();
  check('2. After a reload: still the cached list', eq(await opts(CF.Department), ['Engineering', 'Finance', 'Sales']));

  // Pick a value (unsaved), then refresh Department.
  await W(CF.Department).locator('.ts-control').click();
  await page.locator('.ts-dropdown:visible .option', { hasText: 'Sales' }).first().click(); await page.waitForTimeout(200);
  await refresh(CF.Department);
  check('3. Refresh: the new values appear', eq(await opts(CF.Department), ['Engineering', 'Finance', 'Legal', 'Sales', 'Support']), J(await opts(CF.Department)));
  check('3. The unsaved selection (Sales) is kept', await page.locator(`select[name$="CustomField-${CF.Department}-Values"]`).inputValue() === 'Sales');
  check('3. Only that field changed (Cost Center still cached)', eq(await opts(CF.CostCenter), ['CC-100', 'CC-200']), J(await opts(CF.CostCenter)));
  await H.screenshot(page, 'basic-department-refreshed');

  await W(CF.Department).locator('.ts-control').click();
  await page.locator('.ts-dropdown:visible .option', { hasText: 'Legal' }).first().click(); await page.waitForTimeout(200);
  await refresh(CF.CostCenter);
  check('4. Refresh Cost Center: CC-300 appears', (await opts(CF.CostCenter)).includes('CC-300'), J(await opts(CF.CostCenter)));
  await page.locator(`select[name$="CustomField-${CF.CostCenter}-Values"]`).evaluate(s => s.tomselect.addItem('CC-300'));

  await page.locator('[name=SubmitTicket]:visible').last().click(); await page.waitForTimeout(2500);
  const saved = JSON.parse(H.perl(`my $t=RT::Ticket->new(RT->SystemUser); $t->Load(${TICKET}); print JSON::encode_json({ map { my $n=$_; ($n => [ sort map { $_->Content } @{ $t->CustomFieldValues($n)->ItemsArrayRef } ]) } ("Department","Cost Center") });`));
  check('5. Saving still works: Department=Legal, Cost Center has CC-300', eq(saved['Department'], ['Legal']) && saved['Cost Center'].includes('CC-300'), J(saved));
  check('No JS errors', errors.length === 0, errors.join(' | '));
  H.done();
  await b.close();
})().catch(H.crash);
