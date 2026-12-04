// Shared setup for RT-Extension-RefreshExternalCF's claude-tests.
//
// Environment (all optional):
//   RT_URL        RT's address                   default http://localhost:8080
//   RTPATH        RT's install directory         default /opt/rt
//   RT_USER / RT_PASSWORD                        default root / password
//   CHROME        browser executable for Playwright (default: Playwright's own Chromium)
//   RT_RESTART    shell command that restarts RT (needed by stock.js only)
//   SCREENSHOTS   directory for screenshots      default: none taken
//
// The fixture (fields, tickets, test sources) comes from setup.pl; run it,
// and restart RT, before the tests.
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');
const { chromium } = require('playwright');

const BASE = (process.env.RT_URL || 'http://localhost:8080').replace(/\/+$/, '');
const RTPATH = (process.env.RTPATH || '/opt/rt').replace(/\/+$/, '');
const DIR = `${RTPATH}/var/refresh-external-cf-tests`;
if (!fs.existsSync(`${DIR}/fixture.json`)) {
  console.log(`CRASH no fixture in ${DIR}: run  RTPATH=${RTPATH} perl ${path.join(__dirname, 'setup.pl')}  and restart RT first`);
  process.exit(1);
}
const fixture = JSON.parse(fs.readFileSync(`${DIR}/fixture.json`, 'utf8'));
// Custom field ids by name without spaces: CF.ClientOrders, CF.BigList, ...
const CF = Object.fromEntries(Object.entries(fixture.cf).map(([name, id]) => [name.replace(/\s+/g, ''), id]));
const TICKET = fixture.ticket, TICKET2 = fixture.ticket2;
const LAZY_IDS = Object.keys(fixture.lazy).map(n => fixture.cf[n]).filter(id => id !== CF.AssetModel).sort((a, b) => a - b);

// ---- checks -------------------------------------------------------------
let fails = 0;
const check = (label, cond, detail) => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}${detail !== undefined ? '  ' + detail : ''}`); if (!cond) fails++; };
const J = JSON.stringify;
const eq = (a, b) => J(a) === J(b);
const done = () => { console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED'); process.exitCode = fails ? 1 : 0; };
const crash = e => { console.log('CRASH', (e && e.message || String(e)).split('\n').slice(0, 8).join('\n')); process.exit(1); };

// RT core (/Elements/ShowHistoryHeader) can throw this from its inline
// history-paging script when the history widget is replaced mid-load; it is
// unrelated to custom fields. Only ignored from inline code.
const rtCoreHistoryRace = e => /Cannot read properties of null \(reading 'querySelectorAll'\)/.test(e.message) && !/squished|\.js:/.test(e.stack || '');

// ---- test source: data, caches, switches, call log --------------------------
const SRC = `${DIR}/values.json`;
const readSrc = () => JSON.parse(fs.readFileSync(SRC, 'utf8'));
const writeSrc = data => fs.writeFileSync(SRC, JSON.stringify(data, null, 1));
// Clear the source's caches: all, or only these custom field ids.
const clearCaches = ids => fs.readdirSync(DIR).filter(f => /^cache-cf-/.test(f))
  .filter(f => !ids || ids.some(id => f.startsWith(`cache-cf-${id}.`) || f.startsWith(`cache-cf-${id}-`)))
  .forEach(f => fs.unlinkSync(`${DIR}/${f}`));
// Switches: 'slow' (each fetch takes 4 s) and 'fail' (the source dies).
const flag = (name, on) => { const f = `${DIR}/${name}`; if (on) fs.writeFileSync(f, ''); else if (fs.existsSync(f)) fs.unlinkSync(f); };
const CALLS = `${DIR}/calls.log`;
const mark = () => fs.existsSync(CALLS) ? fs.statSync(CALLS).size : 0;
const callsSince = m => fs.existsSync(CALLS) ? fs.readFileSync(CALLS, 'utf8').slice(m).split('\n').filter(Boolean) : [];
// "Client Orders", "Client Orders category Globex", "Account Orders categories North, South in one call",
// "Cost Center names CC-100, CC-200"
const fetchesSince = m => callsSince(m).filter(l => /^fetched /.test(l)).map(l => l.replace(/.*values for CF /, '').replace(/ from the source.*/, ''));
const clearsSince = m => callsSince(m).filter(l => /^cache cleared /.test(l)).map(l => l.replace(/^cache cleared for CF /, ''));

// ---- RT from Perl ----------------------------------------------------------
const perl = (code, env = {}) => execSync(`perl -e 'use lib "${RTPATH}/local/lib","${RTPATH}/lib"; use RT; RT::LoadConfig(); RT::Init(); ${code}' 2>/dev/null`,
  { env: Object.assign({}, process.env, env) }).toString();
const setup = (...args) => execSync(`perl ${path.join(__dirname, 'setup.pl')} ${args.join(' ')} 2>/dev/null`, { env: Object.assign({}, process.env, { RTPATH }) }).toString();
const resetTicket = () => setup('--reset');
const ticketValues = () => JSON.parse(setup('--show'));
// Set a ticket's values for a field (replacing what's there).
const setCF = (ticket, field, values) => perl(`my $t=RT::Ticket->new(RT->SystemUser); $t->Load(${ticket});
  my $v=$t->CustomFieldValues("${field}"); while (my $x=$v->Next) { $t->DeleteCustomFieldValue(Field=>"${field}", Value=>$x->Content) }
  $t->AddCustomFieldValue(Field=>"${field}", Value=>$_) for (${values.map(v => JSON.stringify(v).replace(/'/g, "'\\''")).join(',')});`);
const restart = () => {
  if (!process.env.RT_RESTART) throw new Error('set RT_RESTART to a command that restarts RT');
  execSync(process.env.RT_RESTART, { stdio: 'inherit' });
};

// ---- browser ----------------------------------------------------------------
const launch = () => chromium.launch(Object.assign({ args: ['--no-sandbox'] }, process.env.CHROME ? { executablePath: process.env.CHROME } : {}));
const login = async page => {
  await page.goto(BASE + '/'); await page.fill('input[name=user]', process.env.RT_USER || 'root'); await page.fill('input[name=pass]', process.env.RT_PASSWORD || 'password');
  await page.click('button[type=submit], input[type=submit]'); await page.waitForLoadState('networkidle');
};
const SHOTS = process.env.SCREENSHOTS || '';
const screenshot = async (page, name, opts) => {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  await page.screenshot(Object.assign({ path: path.join(SHOTS, name + '.png') }, opts || {}));
};

module.exports = { BASE, RTPATH, DIR, fixture, CF, TICKET, TICKET2, LAZY_IDS, check, J, eq, done, crash, rtCoreHistoryRace,
  SRC, readSrc, writeSrc, clearCaches, flag, mark, callsSince, fetchesSince, clearsSince,
  perl, setup, resetTicket, ticketValues, setCF, restart, launch, login, screenshot };
