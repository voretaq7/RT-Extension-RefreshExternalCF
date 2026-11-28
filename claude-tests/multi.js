// Multi-value cascade parents. Fields from setup.pl:
//   Clients         multi-value, Select box  (eager parent)
//   Clients Orders  lazy (focus), single-value child, source: ExternalValuesForCategory (one call per category)
//   Accounts        multi-value, List render (checkboxes)  (eager parent)
//   Account Orders  lazy (focus), multi-value child, source: ExternalValuesForCategories (one call for all)
const H = require('./helper');
const { BASE, CF, TICKET, check, rtCoreHistoryRace, flag } = H;

const o = (name, category, description) => Object.assign({ name, category }, description ? { description } : {});
const src = H.readSrc();
Object.assign(src, {
  'Clients': ['Acme', 'Globex', 'Initech'],
  'Clients Orders': [o('A-1', 'Acme', 'Acme first'), o('A-2', 'Acme'), o('G-1', 'Globex', 'Globex first'), o('G-2', 'Globex'), o('I-1', 'Initech')],
  'Accounts': ['North', 'South', 'East'],
  'Account Orders': [o('N-1', 'North'), o('S-1', 'South', 'South one'), o('S-2', 'South'), o('E-1', 'East')],
});
const saveSrc = () => H.writeSrc(src);
saveSrc();
const clearCaches = () => H.clearCaches([CF.Clients, CF.ClientsOrders, CF.Accounts, CF.AccountOrders]);
clearCaches();

const perl = code => H.perl(`my $t=RT::Ticket->new(RT->SystemUser); $t->Load(${TICKET}); ${code}`);
const setTicket = want => perl(`my %w = %{ JSON::decode_json(q{${JSON.stringify(want)}}) }; for my $n (keys %w) { my $v=$t->CustomFieldValues($n); while (my $x=$v->Next) { $t->DeleteCustomFieldValue(Field=>$n, Value=>$x->Content) } $t->AddCustomFieldValue(Field=>$n, Value=>$_) for @{$w{$n}} }`);
const ticketCF = names => JSON.parse(perl(`print JSON::encode_json({ map { my $n=$_; ($n => [ sort map { $_->Content } @{ $t->CustomFieldValues($n)->ItemsArrayRef } ]) } (${names.map(x => `"${x}"`).join(',')}) });`));
setTicket({ 'Clients': ['Acme'], 'Clients Orders': ['A-1'], 'Accounts': ['North'], 'Account Orders': ['N-1'] });

const mark = H.mark;
const fetchesSince = m => H.fetchesSince(m).map(f => f.replace(/ in one call$/, '')).filter(f => /^(Clients|Account) Orders/.test(f));
const clearsSince = m => H.clearsSince(m).filter(f => /^(Clients|Account) Orders/.test(f));

const canon = v => Array.isArray(v) ? v.map(canon) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map(k => [k, canon(v[k])])) : v;
const eq = (a, b) => JSON.stringify(canon(a)) === JSON.stringify(canon(b));
const J = JSON.stringify;
const S = a => [...a].sort();

(async () => {
  const b = await H.launch();
  const page = await (await b.newContext({ viewport: { width: 1200, height: 900 } })).newPage();
  const errors = [];
  page.on('pageerror', e => { if (!rtCoreHistoryRace(e)) errors.push(e.message); });
  page.on('console', x => { if (x.type() === 'error' && !/404|Failed to load resource|Response Status Error/.test(x.text()) && !/^htmx:(afterRequest|sendAbort|abort)$/.test(x.text().trim())) errors.push(x.text()); });
  await H.login(page);

  const W = id => page.locator(`.refresh-external-cf[data-cf-id="${id}"]`).first();
  // Open a TomSelect by clicking its control. Dropdowns with a search box
  // (RT: 10+ values; or RT-Extension-CFAlwaysSearch) ignore the first click
  // after being closed with Escape, so click again if nothing opened.
  const openCtl = async ctl => { await ctl.click();
    try { await page.locator('.ts-dropdown:visible .option').first().waitFor({ timeout: 1200 }); }
    catch (e) { await ctl.click(); await page.locator('.ts-dropdown:visible .option').first().waitFor({ timeout: 5000 }); } };
  const info = id => W(id).evaluate(w => {
    const sel = w.querySelector('select:not([name$="-Complete"])');
    return {
      state: w.dataset.lazyState || '', scope: S(JSON.parse(w.dataset.scopeValues || '[]')), busy: w.classList.contains('refresh-external-cf-busy'),
      opts: [...sel.options].map(x => x.value).filter(Boolean).sort(),
      selected: [...sel.options].filter(x => x.selected).map(x => x.value).filter(Boolean).sort(),
      // TomSelect moves selected <option>s out of their <optgroup> in the DOM;
      // its own option data (what the dropdown is drawn from) keeps the group.
      groups: (() => { const ts = sel.tomselect, g = {};
        Object.values(ts ? ts.options : {}).filter(x => x.value && x.optgroup).forEach(x => (g[(ts.optgroups[x.optgroup] || {}).label || x.optgroup] ||= []).push(x.value));
        return Object.keys(g).sort().map(k => k + ':' + g[k].sort().join(',')); })(),
      labels: Object.fromEntries([...sel.options].filter(x => x.value).map(x => [x.value, x.textContent.trim()])),
    };
    function S(a) { return [...a].sort(); }
  });
  const idle = async id => { await page.waitForFunction(id => { const w = document.querySelector(`.refresh-external-cf[data-cf-id="${id}"]`);
    return w && !w.classList.contains('refresh-external-cf-busy') && !w._rexcfInFlight; }, id, { timeout: 20000 }); await page.waitForTimeout(400); };
  const clientsTS = `select[name$="CustomField-${CF.Clients}-Values"]`;
  const addClient = async name => {
    const control = page.locator(clientsTS).locator('xpath=following-sibling::div[contains(@class,"ts-wrapper")][1]//div[contains(@class,"ts-control")]');
    await openCtl(control); await page.locator('.ts-dropdown:visible .option', { hasText: name }).first().click();
    await page.keyboard.press('Escape'); await page.waitForTimeout(200);
    // A multi-value dropdown with a search box can stay open after Escape
    // (focus isn't in its search input after a mouse pick); click outside it,
    // as a user would, so it doesn't cover the field below.
    if (await page.locator(clientsTS).evaluate(s => s.tomselect.isOpen)) { await page.locator('body').click({ position: { x: 3, y: 300 } }); await page.waitForTimeout(150); }
  };
  const removeClient = name => page.locator(clientsTS).evaluate((s, n) => s.tomselect.removeItem(n), name);
  const account = name => page.locator(`input[type=checkbox][name$="CustomField-${CF.Accounts}-Values"][value="${name}"]`);
  const open = async (url = `/Ticket/ModifyAll.html?id=${TICKET}`) => { await page.goto(BASE + url, { referer: BASE + '/' }); await page.waitForLoadState('networkidle'); await page.waitForTimeout(500); };

  // ---------------------------------------------------------------------
  console.log('--- Page load');
  let m = mark();
  await open();
  let c = await info(CF.ClientsOrders), a = await info(CF.AccountOrders);
  check('1. Page load: no fetch for either child', fetchesSince(m).length === 0, J(fetchesSince(m)));
  check('1. Children are placeholders holding their saved values',
    c.state === 'placeholder' && eq(c.opts, ['A-1']) && a.state === 'placeholder' && eq(a.opts, ['N-1']), J({ c, a }));

  // ---------------------------------------------------------------------
  console.log('--- Clients (multi-select) -> Clients Orders (one call per category)');
  m = mark();
  await addClient('Globex'); await idle(CF.ClientsOrders);
  c = await info(CF.ClientsOrders);
  check('2. Clients = Acme + Globex: fetched exactly those two categories', eq(S(fetchesSince(m)), ['Clients Orders category Acme', 'Clients Orders category Globex']), J(fetchesSince(m)));
  check('2. Child shows Acme and Globex orders only, grouped by client', c.state === 'scoped' && eq(c.scope, ['Acme', 'Globex']) &&
    eq(c.opts, ['A-1', 'A-2', 'G-1', 'G-2']) && eq(c.groups, ['Acme:A-1,A-2', 'Globex:G-1,G-2']), J(c));
  check('2. Saved order A-1 still selected (Acme still selected)', eq(c.selected, ['A-1']), J(c.selected));
  await W(CF.ClientsOrders).locator('.ts-control').click(); await page.waitForTimeout(300);
  const shownGroups = await page.locator('.ts-dropdown:visible .optgroup-header').allTextContents();
  await H.screenshot(page, 'multi-grouped', { clip: await W(CF.ClientsOrders).boundingBox().then(x => ({ x: x.x - 6, y: x.y - 30, width: x.width + 12, height: x.height + 260 })) });
  await page.keyboard.press('Escape');
  check('2. Dropdown shows a header per client', eq(S(shownGroups), ['Acme', 'Globex']), J(shownGroups));

  m = mark();
  await addClient('Initech'); await idle(CF.ClientsOrders);
  c = await info(CF.ClientsOrders);
  check('3. Add Initech: only Initech fetched (others cached in the source)', eq(fetchesSince(m), ['Clients Orders category Initech']), J(fetchesSince(m)));
  check('3. Three groups now', eq(c.groups, ['Acme:A-1,A-2', 'Globex:G-1,G-2', 'Initech:I-1']), J(c.groups));

  m = mark();
  await removeClient('Acme'); await idle(CF.ClientsOrders);
  c = await info(CF.ClientsOrders);
  check('4. Remove Acme: no fetch; Acme orders gone; A-1 cleared', fetchesSince(m).length === 0 && eq(c.opts, ['G-1', 'G-2', 'I-1']) && eq(c.selected, []) && eq(c.scope, ['Globex', 'Initech']), `${J(fetchesSince(m))} ${J(c)}`);

  // refresh: clears and refetches each selected category
  src['Clients Orders'].push(o('G-3', 'Globex')); saveSrc();
  m = mark();
  await W(CF.ClientsOrders).locator('.refresh-external-cf-button').click(); await idle(CF.ClientsOrders);
  c = await info(CF.ClientsOrders);
  check('5. Refresh: cache cleared and refetched for each selected client, nothing else',
    eq(S(clearsSince(m)), ['Clients Orders category Globex', 'Clients Orders category Initech']) && eq(S(fetchesSince(m)), ['Clients Orders category Globex', 'Clients Orders category Initech']), `${J(clearsSince(m))} ${J(fetchesSince(m))}`);
  check('5. New order G-3 appears', c.opts.includes('G-3'), J(c.opts));

  m = mark();
  await removeClient('Globex'); await removeClient('Initech'); await idle(CF.ClientsOrders);
  c = await info(CF.ClientsOrders);
  check('6. Remove all clients: empty list, no fetch', eq(c.opts, []) && fetchesSince(m).length === 0 && eq(c.scope, []), `${J(c)} ${J(fetchesSince(m))}`);

  // rapid changes against a slow source: the list must end up matching the final selection
  clearCaches(); flag('slow', true);
  m = mark();
  await addClient('Acme'); await addClient('Globex'); await removeClient('Acme'); await addClient('Initech'); await removeClient('Globex');
  await page.waitForTimeout(500); await idle(CF.ClientsOrders);
  await page.waitForTimeout(1500); await idle(CF.ClientsOrders);     // allow a self-correcting reload
  flag('slow', false);
  c = await info(CF.ClientsOrders);
  const parentNow = await page.locator(clientsTS).evaluate(s => [...s.options].filter(o => o.selected).map(o => o.value).sort());
  check('6b. Five rapid changes, slow source: list matches the final selection (Initech)', eq(parentNow, ['Initech']) && eq(c.scope, ['Initech']) && eq(c.opts, ['I-1']) && !c.busy, `${J(parentNow)} ${J(c)}`);

  // ---------------------------------------------------------------------
  console.log('--- Accounts (checkbox list) -> Account Orders (one call for all categories)');
  await open(); m = mark();
  await account('South').check(); await idle(CF.AccountOrders);
  a = await info(CF.AccountOrders);
  check('7. Tick South (North already ticked): ONE batched call for North and South', eq(fetchesSince(m), ['Account Orders categories North, South']), J(fetchesSince(m)));
  check('7. Child shows North and South orders, grouped; saved N-1 kept', a.state === 'scoped' && eq(a.groups, ['North:N-1', 'South:S-1,S-2']) && eq(a.selected, ['N-1']), J(a));

  m = mark();
  await account('East').check(); await idle(CF.AccountOrders);
  a = await info(CF.AccountOrders);
  check('8. Tick East: batched call asks only for East', eq(fetchesSince(m), ['Account Orders categories East']) && a.opts.includes('E-1'), `${J(fetchesSince(m))} ${J(a.opts)}`);

  // pick a second order in the multi-value child, then untick North
  await openCtl(W(CF.AccountOrders).locator('.ts-control')); await page.locator('.ts-dropdown:visible .option', { hasText: 'S-2' }).first().click();
  await page.keyboard.press('Escape'); await page.waitForTimeout(200);
  m = mark();
  await account('North').uncheck(); await idle(CF.AccountOrders);
  a = await info(CF.AccountOrders);
  check('9. Untick North: no fetch; North orders gone; S-2 kept, N-1 dropped', fetchesSince(m).length === 0 && eq(a.opts, ['E-1', 'S-1', 'S-2']) && eq(a.selected, ['S-2']), `${J(fetchesSince(m))} ${J(a)}`);

  // ---------------------------------------------------------------------
  console.log('--- Save, then open the placeholder on a fresh page');
  await addClient('Globex'); await idle(CF.ClientsOrders);
  await addClient('Initech'); await idle(CF.ClientsOrders);
  await openCtl(W(CF.ClientsOrders).locator('.ts-control')); await page.locator('.ts-dropdown:visible .option', { hasText: 'G-1' }).first().click(); await page.waitForTimeout(200);
  await page.locator('[name=SubmitTicket]:visible').last().click(); await page.waitForTimeout(2500);
  const saved = ticketCF(['Clients', 'Clients Orders', 'Accounts', 'Account Orders']);
  check('10. Saved: Clients=[Acme, Globex, Initech] (Acme came back with the reload), Clients Orders=G-1, Accounts=[East, South], Account Orders=[S-2]',
    eq(saved, { 'Clients': ['Acme', 'Globex', 'Initech'], 'Clients Orders': ['G-1'], 'Accounts': ['East', 'South'], 'Account Orders': ['S-2'] }), J(saved));

  clearCaches(); await open(); m = mark();
  await W(CF.ClientsOrders).locator('.ts-control').click(); await idle(CF.ClientsOrders);
  c = await info(CF.ClientsOrders);
  check('11. Opening the placeholder: scoped to ALL three saved clients, one fetch each', c.state === 'scoped' && eq(c.scope, ['Acme', 'Globex', 'Initech']) &&
    eq(S(fetchesSince(m)), ['Clients Orders category Acme', 'Clients Orders category Globex', 'Clients Orders category Initech']) && eq(c.selected, ['G-1']), `${J(c)} ${J(fetchesSince(m))}`);
  await page.keyboard.press('Escape');

  check('No JS errors', errors.length === 0, errors.join(' | '));
  H.done();
  setTicket({ 'Clients': ['Acme'], 'Clients Orders': ['A-1'], 'Accounts': ['North'], 'Account Orders': ['N-1'] });
  await b.close();
})().catch(e => { flag('slow', false); H.crash(e); });
