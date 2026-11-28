// A value returned under two categories (X-1 for Acme and for Globex) with a
// multi-value parent: the one-category list sends it in both groups,
// TomSelect shows one choice under both headers, saving stores the name.
const H = require('./helper');
const { BASE, CF, TICKET, check } = H;
const src = H.readSrc();
const o = (name, category, description) => Object.assign({ name, category }, description ? { description } : {});
src['Clients'] = ['Acme', 'Globex', 'Initech'];
src['Clients Orders'] = [o('A-1', 'Acme'), o('X-1', 'Acme', 'Acme flavour'), o('G-1', 'Globex'), o('X-1', 'Globex', 'Globex flavour'), o('I-1', 'Initech')];
H.writeSrc(src);
H.clearCaches([CF.Clients, CF.ClientsOrders]);
const perl = c => H.perl(`my $t=RT::Ticket->new(RT->SystemUser); $t->Load(${TICKET}); ${c}`);
const setCF = (n, vals) => H.setCF(TICKET, n, vals);
setCF('Clients', ['Acme']); setCF('Clients Orders', ['A-1']);
(async () => {
  const b = await H.launch();
  const p = await (await b.newContext({ viewport: { width: 1100, height: 1000 } })).newPage();
  const errors = []; p.on('pageerror', e => errors.push(e.message));
  await H.login(p);
  await p.goto(`${BASE}/Ticket/ModifyAll.html?id=${TICKET}`, { referer: BASE + '/' }); await p.waitForLoadState('networkidle');
  const parent = p.locator(`select[name$="CustomField-${CF.Clients}-Values"]`).locator('xpath=following-sibling::div[contains(@class,"ts-wrapper")][1]//div[contains(@class,"ts-control")]');
  await parent.evaluate(e => e.scrollIntoView({ block: 'start' }));
  const resp = p.waitForResponse(r => r.url().includes('/Helpers/RefreshExternalCF') && decodeURIComponent(r.url()).includes(`"CustomField":${CF.ClientsOrders}`));
  await parent.click(); await p.locator('.ts-dropdown:visible .option', { hasText: 'Globex' }).first().click(); await p.keyboard.press('Escape');
  const html = await (await resp).text();
  await p.waitForFunction(id => { const w = document.querySelector(`.refresh-external-cf[data-cf-id="${id}"]`); return w && w.dataset.lazyState === 'scoped' && !w._rexcfInFlight; }, CF.ClientsOrders, { timeout: 20000 }); await p.waitForTimeout(500);

  // 1. markup from the server
  const groups = [...html.matchAll(/<optgroup label="([^"]*)">([\s\S]*?)<\/optgroup>/g)].map(m => [m[1], [...m[2].matchAll(/<option value="([^"]*)"[^>]*>([^<]*)<\/option>/g)].map(x => x[2].trim().replace(/&#(\d+);/g, (_, n) => String.fromCharCode(n)))]);
  console.log('   server markup:', JSON.stringify(groups));
  check('1. Server sends X-1 in BOTH groups',
    JSON.stringify(groups) === JSON.stringify([['Acme', ['A-1', 'X-1']], ['Globex', ['G-1', 'X-1']]]));

  // 2. TomSelect's view
  const ts = await p.locator(`.refresh-external-cf[data-cf-id="${CF.ClientsOrders}"] select.tomselected`).evaluate(s => {
    const t = s.tomselect, x = t.options['X-1'];
    return { groups: [].concat(x.optgroup).map(g => t.optgroups[g].label), text: x.text, count: Object.keys(t.options).filter(k => k !== '').length };
  });
  check('2. TomSelect: X-1 is one choice that belongs to both groups', JSON.stringify(ts.groups) === '["Acme","Globex"]' && ts.count === 3, JSON.stringify(ts));

  // 3. what the user sees
  const w = p.locator(`.refresh-external-cf[data-cf-id="${CF.ClientsOrders}"]`);
  await w.evaluate(e => e.scrollIntoView({ block: 'start' })); await p.evaluate(() => window.scrollBy(0, -40));
  await w.locator('.ts-control').click(); await p.waitForTimeout(400);
  const drawn = await p.$$eval('.ts-dropdown:not([style*="display: none"]) .optgroup', gs => gs.map(g => g.querySelector('.optgroup-header').textContent + ': ' + [...g.querySelectorAll('.option')].map(o => o.textContent.trim()).join(' | ')));
  drawn.forEach(d => console.log('   dropdown  ' + d));
  check('3. Dropdown shows X-1 under the Acme header AND the Globex header',
    drawn.length === 2 && /^Acme: .*X-1/.test(drawn[0]) && /^Globex: .*X-1/.test(drawn[1]));
  const box = await w.boundingBox();
  await H.screenshot(p, 'duplicate-in-both-groups', { clip: { x: box.x - 6, y: Math.max(0, box.y - 30), width: box.width + 12, height: 290 } });

  // 4. selecting it under Globex and saving
  await p.locator('.ts-dropdown:visible .optgroup').nth(1).locator('.option', { hasText: 'X-1' }).click(); await p.waitForTimeout(300);
  await p.locator('[name=SubmitTicket]:visible').last().click(); await p.waitForTimeout(2500);
  const saved = perl('print join ",", map { $_->Content } @{ $t->CustomFieldValues("Clients Orders")->ItemsArrayRef };');
  check('4. Picking it (under Globex) and saving stores the name X-1', saved === 'X-1', saved);
  check('No JS errors', errors.length === 0, errors.join(' | '));
  H.done();
  setCF('Clients', ['Acme']); setCF('Clients Orders', ['A-1']);
  await b.close();
})().catch(H.crash);
