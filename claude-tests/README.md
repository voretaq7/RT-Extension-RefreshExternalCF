# claude-tests

Browser tests (Playwright) for RT-Extension-RefreshExternalCF, run against a
live RT 6 with **only this extension** installed. They use test data sources
and their own fixture, not your data.

**Use a test RT, not production.** `setup.pl` installs test data sources,
writes a config file, and creates (or takes over, by name) custom fields on
the General queue and two tickets.

## Requirements

- RT 6.0 with RT-Extension-RefreshExternalCF installed (`make install`).
  Don't also load it from `RT_SiteConfig.pm`: `stock.js` switches it off and
  on through the config file `setup.pl` writes.
- Node.js with Playwright: `npm install playwright` (here or globally, then
  `NODE_PATH=$(npm root -g)`), and a Chromium (`npx playwright install
  chromium`) or set `CHROME` to a Chrome/Chromium binary.
- Perl with RT's libraries (`setup.pl` and the tests call RT through `perl`
  as the user running them, which must be able to read RT's config and
  database, and write to `$RTPATH/var`).

## Running

```
export RTPATH=/opt/rt6 RT_URL=http://localhost:8080 RT_RESTART='systemctl restart rt'
bash claude-tests/run-all.sh
```

`run-all.sh` runs `setup.pl`, restarts RT, then every suite, one summary line
each. A single suite: `node claude-tests/lazy.js` (after `setup.pl` and a
restart).

| Variable | Default | |
|---|---|---|
| `RTPATH` | `/opt/rt` | RT's install directory |
| `RT_URL` | `http://localhost:8080` | RT's address |
| `RT_USER`, `RT_PASSWORD` | `root`, `password` | a SuperUser login |
| `RT_RESTART` | (none) | a command that restarts RT; needed by `run-all.sh` and `stock.js` |
| `CHROME` | Playwright's Chromium | browser binary |
| `SCREENSHOTS` | (none) | a directory to save screenshots in |

## What `setup.pl` sets up

- Test data sources, copied to `$RTPATH/local/lib/RT/CustomFieldValues/`:
  `RefreshExternalCFTest` (whole list, `ExternalValuesForNames` cached per
  name, `ClearCache`, `ClearCacheForNames`) and `…Scoped` (adds
  `ExternalValuesForCategories`, cached per category, and
  `ClearCacheForCategories`). Their data is the JSON file
  `$RTPATH/var/refresh-external-cf-tests/values.json`; each field's list is
  cached in that directory until the refresh button clears it; every real
  fetch and cache clear is logged to `calls.log` there, which the tests read.
  Switch files `slow` (each fetch takes 4 s), `fail` (the source dies) and
  `no-fornames` (the source hides `ExternalValuesForNames`) in the same
  directory.
- `$RTPATH/etc/RT_SiteConfig.d/RefreshExternalCF-tests.pm`: `Plugin()`, the
  sources, and `%RefreshExternalCFLazy` for Client Orders, Vendor Orders,
  Clients Orders, Account Orders (`focus`), Big List (`visible`) and Asset
  Model (`focus`).
- Custom fields on the General queue: Department, Cost Center, Customer →
  Orders, Client → Client Orders, Vendor → Vendor Orders, Big List, Priority
  Level (values stored in RT), Clients → Clients Orders, Accounts (checkbox
  list) → Account Orders; and the asset field Asset Model.
- Two tickets ("RefreshExternalCF test ticket", "RefreshExternalCF stored
  values ticket"), two assets ("RefreshExternalCF test asset 1" and "2",
  Asset Model M-100 and M-200), and `fixture.json` with the ids.

`perl setup.pl --reset` puts the test ticket's lazy-field values back.

## Suites

| Suite | Checks |
|---|---|
| `basic.js` | refresh buttons, cached list until refreshed, unsaved selection kept, saving |
| `lazy.js` | lazy placeholders, focus/visible loading, one-category loads, rapid parent changes, failures, inline edit |
| `cascade.js` | RT's own cascade with the refresh button (child, parent, unsaved parent, slow refresh) |
| `fail.js` | HTTP errors, network errors, helper refusals, the source dying |
| `multi.js` | multi-value parents (multi-select, checkbox list), one fetch for the categories not cached, refresh clearing only the categories shown |
| `dupecheck.js` | a name returned under two categories |
| `search.js` | Query Builder: buttons, lazy fields, one refresh for every copy, failures |
| `search-asset.js` | asset Query Builder |
| `search-stored.js` | "Not in …" values, type-ahead, typed values, matches / doesn't match |
| `search-names.js` | Query Builder lists: only values stored in RT, looked up with `ExternalValuesForNames` (never the whole list), order, the "Not in …" group, a source without the method, a failing lookup, nothing stored, refresh (`ClearCacheForNames` with the stored names, not `ClearCache`) |
| `stock.js` | with the extension on, every field shows what stock RT shows (needs `RT_RESTART`) |

Tests that need other extensions (e.g. RT-Extension-CFValueDescriptions'
labels on these widgets) are kept outside this repository.
