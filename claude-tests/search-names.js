// Query Builder: the value lists are the values stored in RT, looked up in
// the source by name (ExternalValuesForNames), never the source's whole
// list. Order (the source's sortorder), one option per name, the "Not in ..."
// group, a source without ExternalValuesForNames, a failing lookup, a field
// with no stored values, and refresh (ClearCacheForNames for the stored
// names, then the lookup; never ClearCache).
const fs = require('fs');
const H = require('./helper');
const { BASE, RTPATH, J, eq, check, flag, TICKET, TICKET2, setCF, mark, callsSince, fetchesSince } = H;
const BUILD = '/Search/Build.html?Query=' + encodeURIComponent("Queue = 'General'");
const GROUP = 'Not in RefreshExternalCF test source (JSON file)';
const LOG = `${RTPATH}/var/log/rt.log`;
const logSize = () => fs.existsSync(LOG) ? fs.statSync(LOG).size : 0;
const logSince = n => fs.existsSync(LOG) ? fs.readFileSync(LOG, 'utf8').slice(n) : '';

const srcOrig = H.readSrc();
const src = JSON.parse(JSON.stringify(srcOrig));
src['Cost Center'] = ['CC-300', 'CC-100', 'CC-200', 'CC-400'];    // the source's own order, not by name
H.writeSrc(src);
H.clearCaches();
// Stored: main ticket CC-100 (from setup.pl), second ticket CC-300, CC-200 and CC-999 (not in the source).
setCF(TICKET, 'Cost Center', ['CC-100']);
setCF(TICKET2, 'Cost Center', ['CC-300', 'CC-200', 'CC-999']);
setCF(TICKET2, 'Orders', ['A-1']);    // with the main ticket's X-1 (twice in the source: Acme and Globex)
const restore = () => {
  H.writeSrc(srcOrig); flag('fail', false); flag('no-fornames', false); flag('no-clearnames', false); flag('slow', false);
  setCF(TICKET, 'Cost Center', ['CC-100']); setCF(TICKET2, 'Cost Center', []);
};

(async () => {
  const b = await H.launch();
  const page = await (await b.newContext({ viewport: { width: 1300, height: 1000 } })).newPage();
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await H.login(page);

  // The search widget for one field, as the Query Builder loads it.
  const widget = async (field, mode = 'load') => {
    const r = await page.request.get(`${BASE}/Helpers/RefreshExternalCFSearch?CustomField=${H.fixture.cf[field]}&Name=${encodeURIComponent(`ValueOfCF.{${field}}`)}&Mode=${mode}`, { headers: { Referer: BASE + '/' } });
    const html = await r.text();
    const parsed = await page.evaluate(h => {
      const s = new DOMParser().parseFromString(`<div>${h}</div>`, 'text/html').querySelector('select');
      if (!s) return null;
      return { opts: [...s.options].filter(o => !o.closest('optgroup') && o.value !== '' && o.value !== 'NULL').map(o => [o.value, o.textContent.trim()]),
               groups: [...s.querySelectorAll('optgroup')].map(g => ({ label: g.label, values: [...g.querySelectorAll('option')].map(o => o.value) })),
               state: s.getAttribute('data-rexcf-search-state') };
    }, html);
    return Object.assign({ status: r.status() }, parsed);
  };
  const names = w => w.opts.map(o => o[0]);

  // ------------------------------------------------------------ the page
  let m = mark();
  await page.goto(BASE + BUILD, { referer: BASE + '/' }); await page.waitForLoadState('networkidle'); await page.waitForTimeout(500);
  let f = fetchesSince(m);
  check('1. Building the Query Builder fetches no field\'s whole list (ExternalValues)', f.length > 0 && f.every(x => / names /.test(x)), J(f));
  const perField = {}; f.forEach(x => { const n = x.replace(/ names .*/, ''); perField[n] = (perField[n] || 0) + 1; });
  check('1. ... one lookup per non-lazy field, with exactly its stored names', f.includes('Cost Center names CC-100, CC-200, CC-300, CC-999') && f.includes('Department names Legal')
    && Object.values(perField).every(n => n === 1) && !f.some(x => /^Big List|^Client Orders/.test(x)), J(f));

  // ------------------------------------------------------------ order, group, duplicates
  H.clearCaches(); m = mark();
  let w = await widget('Cost Center');
  check('2. Lists the stored values the source has, in the source\'s order (sortorder), not by name', w.status === 200 && eq(names(w), ['CC-300', 'CC-100', 'CC-200']), J(w));
  check('2. ... CC-400 (in the source, stored nowhere) isn\'t listed', !names(w).includes('CC-400'));
  check('2. ... the stored value the source doesn\'t have is in the "Not in ..." group', eq(w.groups, [{ label: GROUP, values: ['CC-999'] }]), J(w.groups));
  check('2. ... one lookup, no whole-list fetch', J(fetchesSince(m)) === J(['Cost Center names CC-100, CC-200, CC-300, CC-999']), J(fetchesSince(m)));
  m = mark();
  w = await widget('Cost Center');
  check('2. ... loading again: the source\'s cache is used (no fetch, nothing cleared)', eq(names(w), ['CC-300', 'CC-100', 'CC-200']) && callsSince(m).length === 0, J(callsSince(m)));
  w = await widget('Orders');
  check('3. A name the source has in two categories (X-1) is listed once', eq(names(w), ['A-1', 'X-1']) && w.groups.length === 0, J(w));

  // ------------------------------------------------------------ refresh
  m = mark();
  w = await widget('Cost Center', 'refresh');
  const calls = callsSince(m);
  check('4. Refresh: ClearCacheForNames with the stored names, then the lookup; not ClearCache, no whole list',
    J(calls) === J(['cache cleared for CF Cost Center names CC-100, CC-200, CC-300, CC-999', 'fetched 3 values for CF Cost Center names CC-100, CC-200, CC-300, CC-999 from the source'])
    && eq(names(w), ['CC-300', 'CC-100', 'CC-200']), J(calls));
  setCF(TICKET2, 'Cost Center', ['CC-300', 'CC-200', 'CC-999', 'CC-400']);
  m = mark();
  w = await widget('Cost Center', 'refresh');
  check('4. ... and it picks up a value set on a ticket since (CC-400)', eq(names(w), ['CC-300', 'CC-100', 'CC-200', 'CC-400'])
    && J(H.clearsSince(m)) === J(['Cost Center names CC-100, CC-200, CC-300, CC-400, CC-999']) && J(fetchesSince(m)) === J(['Cost Center names CC-100, CC-200, CC-300, CC-400, CC-999']), J({ w: names(w), c: callsSince(m) }));
  setCF(TICKET2, 'Cost Center', ['CC-300', 'CC-200', 'CC-999']);
  flag('no-clearnames', true); m = mark();
  w = await widget('Cost Center', 'refresh');
  flag('no-clearnames', false);
  check('4. Source without ClearCacheForNames: a refresh clears nothing (no fallback to ClearCache); the lookup uses its cache', eq(names(w), ['CC-300', 'CC-100', 'CC-200']) && callsSince(m).length === 0, J(callsSince(m)));

  // ------------------------------------------------------------ no ExternalValuesForNames
  flag('no-fornames', true);
  m = mark();
  w = await widget('Cost Center');
  check('5. Source without ExternalValuesForNames: the stored names, sorted by name, plain', eq(w.opts, [['CC-100', 'CC-100'], ['CC-200', 'CC-200'], ['CC-300', 'CC-300'], ['CC-999', 'CC-999']]), J(w.opts));
  check('5. ... no "Not in ..." group (no way to tell), and no call to the source at all', w.groups.length === 0 && callsSince(m).length === 0, J({ g: w.groups, calls: callsSince(m) }));
  flag('no-fornames', false);

  // ------------------------------------------------------------ the lookup fails
  H.clearCaches(); flag('fail', true);
  const l = logSize();
  w = await widget('Cost Center');
  flag('fail', false);
  check('6. Failing lookup: still 200, the stored names plain and sorted, no group', w.status === 200 && eq(names(w), ['CC-100', 'CC-200', 'CC-300', 'CC-999']) && w.groups.length === 0, J(w));
  const logged = logSince(l);
  check('6. ... a warning in RT\'s log', /\[warning\]: RefreshExternalCF: ExternalValuesForNames for custom field 'Cost Center' failed: Test source unavailable/.test(logged), J(logged.split('\n').filter(x => /RefreshExternalCF/.test(x))));

  // ------------------------------------------------------------ nothing stored
  setCF(TICKET, 'Cost Center', []); setCF(TICKET2, 'Cost Center', []);
  m = mark();
  w = await widget('Cost Center');
  check('7. No stored values: only "-" and "(no value)", and no call to the source', w.status === 200 && w.opts.length === 0 && w.groups.length === 0 && callsSince(m).length === 0, J({ w, calls: callsSince(m) }));

  // ------------------------------------------------------------ in the page, end to end
  setCF(TICKET, 'Cost Center', ['CC-100']); setCF(TICKET2, 'Cost Center', ['CC-200']);
  await page.goto(BASE + BUILD, { referer: BASE + '/' }); await page.waitForLoadState('networkidle'); await page.waitForTimeout(500);
  const inPage = await page.locator('select[name="ValueOfCF.{Cost Center}"]').first().evaluate(s => [...s.options].map(o => o.value));
  check('8. The page\'s dropdown: the same list', eq(inPage, ['', 'NULL', 'CC-100', 'CC-200']), J(inPage));

  check('No JS errors', errors.length === 0, errors.join(' | '));
  restore();
  H.done();
  await b.close();
})().catch(e => { try { restore(); } catch (x) {} H.crash(e); });
