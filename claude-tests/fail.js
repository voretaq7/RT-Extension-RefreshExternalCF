// Failures of the refresh button: HTTP 500, the helper refusing, a network
// error (no page reload), a real refusal (tampered field id) and the source
// dying inside ExternalValues. Each time the field stays, unlocked, with its
// value, and RT shows a warning.
const H = require('./helper');
const { BASE, CF, TICKET, flag } = H;
const result = (ok, label, detail) => H.check(label, ok, detail);
(async () => {
  const b = await H.launch();
  const p = await (await b.newContext()).newPage();
  await H.login(p);
  await p.goto(`${BASE}/Ticket/ModifyAll.html?id=${TICKET}`); await p.waitForSelector(`.refresh-external-cf[data-cf-id="${CF.Orders}"] select.tomselected`);
  const w = p.locator(`.refresh-external-cf[data-cf-id="${CF.Orders}"]`);
  const state = () => w.evaluate(w => ({ selectPresent: !!w.querySelector('select.tomselected'), busy: w.classList.contains('refresh-external-cf-busy'), disabled: w.querySelector('select.tomselected').tomselect.isDisabled, btnDisabled: w.querySelector('button').disabled }));
  for (const [label, handler] of [
    ['HTTP 500', r => r.fulfill({ status: 500, body: 'boom' })],
    ['HX-Reswap: none (helper refusal path)', r => r.fulfill({ status: 200, headers: { 'HX-Reswap': 'none', 'HX-Trigger': JSON.stringify({ actionsChanged: { messages: ['Unable to refresh values'], isWarning: 1 } }) }, body: '' })],
    ['network error', r => r.abort()],
  ]) {
    await p.route('**/Helpers/RefreshExternalCF*', handler);
    await w.locator('.refresh-external-cf-button').click(); await p.waitForTimeout(800);
    const s = await state();
    result(s.selectPresent && !s.busy && !s.disabled && !s.btnDisabled, `${label}: field kept and unlocked afterwards`, JSON.stringify(s));
    await p.unroute('**/Helpers/RefreshExternalCF*');
  }
  await p.evaluate(() => { window.__noReload = 1; }); await p.waitForTimeout(3000);
  result(await p.evaluate(() => window.__noReload === 1), 'No page reload after network error (waited 3s)');
  // real refusal from the helper: tamper with the CF id so the InputName check fails
  await w.locator('button').evaluate((btn, other) => { const v = JSON.parse(btn.getAttribute('hx-vals')); const a = JSON.parse(v.RenderArgs); a.CustomField = other; v.RenderArgs = JSON.stringify(a); btn.setAttribute('hx-vals', JSON.stringify(v)); }, CF.Department);
  const resp = p.waitForResponse(r => r.url().includes('RefreshExternalCF'));
  await w.locator('.refresh-external-cf-button').click(); const r = await resp; await p.waitForTimeout(800);
  const s = await state();
  result(r.headers()['hx-reswap'] === 'none' && !s.disabled, 'Real helper refusal (CF id / input name mismatch)', `reswap=${r.headers()['hx-reswap']}, unlocked=${!s.disabled}`);
  // real exception inside ExternalValues -> the helper's refusal, not RT's error page
  await w.locator('button').evaluate((btn, id) => { const v = JSON.parse(btn.getAttribute('hx-vals')); const a = JSON.parse(v.RenderArgs); a.CustomField = id; v.RenderArgs = JSON.stringify(a); btn.setAttribute('hx-vals', JSON.stringify(v)); }, CF.Orders);
  flag('fail', true); H.clearCaches([CF.Orders]);
  const before = await p.locator(`select[name$="CustomField-${CF.Orders}-Values"]`).inputValue();
  const resp2 = p.waitForResponse(r => r.url().includes('RefreshExternalCF'));
  await w.locator('.refresh-external-cf-button').click(); const r2 = await resp2; await p.waitForTimeout(800);
  flag('fail', false);
  const s2 = await state(); const after = await p.locator(`select[name$="CustomField-${CF.Orders}-Values"]`).inputValue();
  result(r2.headers()['hx-reswap'] === 'none' && s2.selectPresent && !s2.disabled && before === after, 'Source throws inside ExternalValues: field kept, unlocked, value unchanged',
    `HTTP ${r2.status()}, reswap=${r2.headers()['hx-reswap']}, kept=${s2.selectPresent}, unlocked=${!s2.disabled}, '${before}' -> '${after}'`);
  result(await p.locator('text=Unable to refresh values').first().isVisible().catch(() => false), "'Unable to refresh values' warning shown to user");
  H.done();
  await b.close();
})().catch(e => { flag('fail', false); H.crash(e); });
