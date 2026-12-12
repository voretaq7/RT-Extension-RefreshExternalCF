# RT-Extension-RefreshExternalCF

Adds a per-field **refresh** button to every *Select* custom field whose
values come from an `RT::CustomFieldValues::External` source (render type
"Select box" or "Dropdown"). Clicking it re-runs that field's
`ExternalValues` and re-renders **only that field** via htmx, keeping the
user's current (unsaved) selection when it still exists in the new list.

Optionally, slow fields can be **lazy-loaded**: rendered without calling the
source at all, and loaded only when used — and a cascade child can load just
the values for its parent's current value (e.g. one customer's orders).

Targets RT 6.0.x (built against 6.0.4 source).

## How it works

| Piece | What it does |
|---|---|
| `html/Callbacks/RefreshExternalCF/Elements/EditCustomField/EditComponentName` | Hooks the `EditComponentName` callback in `/Elements/EditCustomField`; for eligible CFs it swaps the stock `EditCustomFieldSelect` for the wrapper below. Every place RT edits CFs through `EditCustomField` gets the button (create/modify pages, inline edit, Quick Create, SelfService, …). |
| `html/Elements/EditCustomFieldSelectRefreshable` | Renders the core `/Elements/EditCustomFieldSelect` unchanged, inside a `<div class="refresh-external-cf">`, plus a button with `hx-get` / `hx-include="closest …"` / `hx-target="closest …"` / `hx-swap="outerHTML"`. For lazy fields it renders instead a placeholder (current values only) or a one-category list (`data-lazy-state` = `placeholder` / `scoped` / `loaded`). |
| `html/Helpers/RefreshExternalCF` (+ SelfService wrapper) | Loads the CF as the current user (context-object rights check copied from RT's CF autocomplete helper), calls the optional `ClearCache` / `ClearCacheForCategories` hook (button clicks only, `Mode=refresh`), for lazy cascade children fetches the parent's categories via `ExternalValuesForCategories` (`Scope`, `ParentValue`), and returns a fresh copy of the wrapper with the submitted selection as `Default`. On any failure it replies `HX-Reswap: none` and fires RT's `actionsChanged` warning. |
| `static/js/refresh-external-cf.js` | Triggers lazy loads (focus, visibility, parent change); locks the field while a request runs (counting overlapping requests); keeps failed refreshes from replacing the field or reloading the page (see *Error handling*); re-binds cascade **children** when the refreshed field is a cascade **parent**. RT's own `htmx.onLoad` handlers re-initialize TomSelect and cascade-child bindings on the new element. |
| `static/css/refresh-external-cf.css` | Layout, dimmed field while busy, and icon → spinner swap while the request is in flight. |

## While a refresh runs

The button is disabled and shows a spinner, and the select itself is
disabled and dimmed (TomSelect's `disable()`), so the user can't change a
value that the response is about to replace. htmx collects the request
parameters (`htmx:configRequest`) before `htmx:beforeRequest`, where the
lock is applied, so the current selection is still sent. The wrapper uses
the class `refresh-external-cf-busy`: RT 6 already uses `.refreshing`
(dimming every child to 0.3).

## Error handling

A failed refresh always leaves the existing field in place, unlocked, with
its current value, and shows a warning. Three RT 6 behaviors made this need
explicit handling — each would otherwise lose data:

| Failure | RT 6 default | What the extension does |
|---|---|---|
| Source class dies in `ExternalValues` | Mason error handler answers **200** with an error page, which htmx swaps in place of the field. The CF's `-Magic` input is outside the wrapper, so saving would **clear the value**. | Helper renders inside `eval`; on error logs it at `error` level and replies `HX-Reswap: none` + RT's `actionsChanged` warning ("Unable to refresh values"). |
| 4xx/5xx from the helper (e.g. a proxy) | `init.js` `htmx:beforeSwap` forces error bodies of non-boosted GETs to be swapped in. | Our `htmx:beforeSwap` listener (registered after RT's) sets `shouldSwap = false` and shows RT's HTTP error alert. |
| Network error / connection drop | `init.js` `htmx:sendError` **reloads the whole page** after 2s for GETs, discarding unsaved form edits. | Capture-phase listener on `window` stops the event before it reaches RT's handler and shows RT's network-error alert instead. |

Note: in `htmx:beforeSwap`, `detail.elt` is the swap *target*; the code
identifies refresh requests by `detail.requestConfig.elt` (the issuer).

## Categorized (cascading) fields

Verified with a single-value *Customer* field and an *Orders* field whose
values carry `category => <customer>` and that is "based on" Customer:

- Refreshing Orders fetches the whole list (all customers) into RT's hidden
  `…-Complete` select, then RT's cascade code re-filters it to the currently
  selected Customer — **including an unsaved Customer change**. The visible
  list shows the new orders for that customer only.
- Changing Customer afterwards filters against the refreshed list (new
  orders for other customers appear too).
- Refreshing Customer adds new customers; Orders keeps filtering correctly.
  A new customer's orders show up once Orders is refreshed.
- Repeated refreshes don't leave stale or duplicated filtering behind.

**Requirement for your source (core RT behavior, not specific to this
extension):** values of the same category must be **contiguous** in the
list `ExternalValues` returns, after RT sorts by `sortorder` then name.
RT's Select widget opens a new `<optgroup>` each time the category changes,
and its cascade filter (`filter_cascade_select` in `cascaded.js`) copies only
the **first** optgroup per label. Appending a new order for an existing
customer at the end of the list makes it silently disappear from the
filtered dropdown, on a plain page load just as after a refresh. Sort by
category (stable) or assign `sortorder` accordingly.

## Lazy loading

### Why

In RT 6.0.4, every external Select field calls its source on these pages
(measured on the demo instance):

| Page | Calls `ExternalValues` for every field? |
|---|---|
| Ticket **Display**, view only | **yes** — RT renders each CF panel's inline-edit form into the page up front, hidden (`/Elements/ShowCustomFieldCustomGroupings`) |
| Ticket Jumbo (ModifyAll), ticket Create | yes |
| Search builder, once the query names a queue | yes (different component; *not* covered by this extension) |

### Configuration

```perl
Set( %RefreshExternalCFLazy,
    'Orders'   => 'focus',     # load on first click/focus of the field
    'Big List' => 'visible',   # load when the field scrolls into view
);
```

Keys are CF names or ids. A lazy field must also be eligible for the button
(external Select, "Select box" or "Dropdown" render type, and in
`@RefreshExternalCFFields` if you use that list).

### Behavior

- **Page load:** the field renders as a placeholder `<select>` holding only
  its current value(s), already selected. The source is not called.
- **Saving without touching it** submits those values unchanged.
- **`focus`:** the first mousedown or focus loads the field (spinner + lock as
  for a refresh); after a click the dropdown re-opens on the loaded list.
- **`visible`:** loads the first time the field is on screen. Fields in the
  hidden inline-edit forms on the Display page load only when the editor is
  opened.
- **Lazy cascade child** (the field is "based on" another, e.g. *Orders*
  based on *Customer*): additionally loads **every time the parent's value
  changes**, scoped to that value:
  - If the source implements `ExternalValuesForCategories`, only the
    parent's selected categories (plus any values without a category) are
    fetched and shown. The current order stays selected if it belongs to
    a selected customer, otherwise it's cleared. Parent with no value →
    empty list, no fetch.
  - **Multi-value parents** (multi-select, or a checkbox list) work the same
    way: every selected value is sent, the child shows those categories
    grouped under a header each (`<optgroup>`), and adding or removing a
    parent value reloads it — fetching only categories your source hasn't
    cached. All of them come from one `ExternalValuesForCategories` call.
    Values are shown exactly as the source returns them, with no
    deduplication (that's the source's job): like RT's own cascade, a name
    returned under two selected categories appears under both headers.
    TomSelect merges the two into one choice (both save the same name), and
    it shows the first one's label under both headers.
  - If it doesn't, the full list is fetched once and the field becomes a
    normal RT cascade field (RT filters it from then on; no more fetches).
  - Rapid parent changes abort the earlier requests (`hx-sync="this:replace"`),
    and every loaded list is checked against the parent's values at that
    moment: if a response was lost in the race, the field reloads (up to 3
    times in a row). The last selection always wins.
- **Refresh button** on a scoped child clears and refetches only the
  categories shown (one `ClearCacheForCategories([...])`, then one
  `ExternalValuesForCategories([...])`). Lazy loads triggered by
  focus/visibility/parent changes **don't** clear anything, so your
  source's cache is used.
- On the server, RT doesn't validate Select values against the list for
  external sources (`RT::CustomField::_CanonicalizeValueSelect` skips it),
  so saving never triggers a full fetch.

### Source class API

Each narrower fetch has a cache-clearing method to pair with it (all
optional; arguments are arrayrefs, untrusted):

| Fetch | Clears its cache | Cleared by |
|---|---|---|
| `ExternalValues` | `ClearCache` | refresh button, edit page, whole list |
| `ExternalValuesForCategories(\@cats)` | `ClearCacheForCategories(\@cats)` | refresh button, edit page, lazy child showing some categories |
| `ExternalValuesForNames(\@names)` | `ClearCacheForNames(\@names)` | refresh button, search page (the stored names) |

A clearing method only drops cached values; the field is drawn again
afterwards, which calls the fetch. Only the method paired with the fetch
is called (no fallback to `ClearCache`). Before 6.0.1 these were
`ExternalValuesForCategory( CATEGORY )` and `RefreshExternalValues`; they
aren't called any more.

```perl
# The parent's selected categories (one, or several for a multi-value
# parent), plus any values without a category.
sub ExternalValuesForCategories {
    my ( $self, $categories ) = @_;         # arrayref of parent values
    return [ map { { name => $_->{id}, category => $_->{customer} } }
             fetch_orders_for_customers(@$categories) ];
}

# Optional, for the search page: only the values with these names (the
# values stored in RT), with their descriptions. Without it the search page
# lists the stored names plain. RT-Extension-CFValueDescriptions uses it too.
sub ExternalValuesForNames {
    my ( $self, $names ) = @_;              # arrayref of names, untrusted
    return [ map { { name => $_->{id}, description => $_->{title} } }
             lookup_orders_by_id(@$names) ];
}

sub ClearCache              { my ( $self ) = @_;              ... }   # the whole list
sub ClearCacheForCategories { my ( $self, $categories ) = @_; ... }   # arrayref
sub ClearCacheForNames      { my ( $self, $names ) = @_;      ... }   # arrayref
```

Same return format as `ExternalValues`; include `category` in what
`ExternalValuesForCategories` returns so values land under the right
header (when one category was asked for, values without one are shown
under it). A per-category cache in the source
keeps switching back and forth between parent values cheap: each switch
reloads the field.

### Search page (Query Builder)

RT's Query Builder (ticket, transaction and asset searches) renders a value
dropdown for every custom field, in hidden rows, while the page is built,
which normally reads each field's whole list. For the fields this extension
handles it never does: a search can only match values stored in RT, so the
dropdown lists those.

- **What's listed:** the values currently set on any ticket, asset or
  transaction (per the field's type), from one
  `SELECT DISTINCT Content FROM ObjectCustomFieldValues` per field. Only
  current values (a search can't match values kept only in history), and
  values from records the user can't see are included. If the source class
  has `ExternalValuesForNames` (see "Source class API" above), it is
  called once with those names, and the values it returns are listed with
  their descriptions, in the source's `sortorder` if it gives one, else by
  name. A source without it gets the stored names, plain, sorted. The
  source's whole list (`ExternalValues`) is never fetched here, so a large
  field (orders, say, when not scoped by customer) costs one query in RT
  and one lookup of the names in use.

- **Refresh button:** every field that gets a button on the edit pages gets
  one next to its value dropdown in the Query Builder too, including copies
  in the "Select Custom Field" rows. One click reloads the field's list
  once (see below) and updates **every** copy of that field on the page
  that has loaded its list; each copy keeps its own selection. Copies are locked, with the
  spinner on their button, while it runs.
- **Lazy fields** (any field in `%RefreshExternalCFLazy`, either mode) show
  only `-` and `(no value)` until their dropdown is first opened (click, or
  tab into it). Then the list is loaded as above and the dropdown opens
  with it. Picking the same field in another row reuses that response.
- **Values no longer in the source:** with `ExternalValuesForNames`, the
  stored values it doesn't return are listed after the others, in a group
  named "Not in *SourceDescription*" (the source class's
  `SourceDescription`), so they can still be searched for (exact match on
  the name; no description). Without it there's no way to tell, so there's
  no group. If `ExternalValuesForNames` fails, a warning is logged and the
  stored names are listed plain. The list is read when the field is built
  (non-lazy fields), on first open (lazy ones), and again on each refresh.
  A refresh here calls the source's `ClearCacheForNames` with the stored
  names (if it has one), then reads the stored values again and calls
  `ExternalValuesForNames` (picking up values set on records since). The
  whole list's cache (`ClearCache`) is left alone: the search page
  doesn't use it, and clearing it would make the next edit page fetch the
  whole list again.
- **Type-ahead:** every one of these dropdowns has a search box (whatever
  `$SelectLiveSearchLimit` says) that filters the loaded list as you type,
  the "Not in ..." group always last. Filtering never re-queries; only the
  refresh button does.
- **Operators:** **is**, **isn't**, **matches** and **doesn't match**
  (TicketSQL `=`, `!=`, `LIKE`, `NOT LIKE`; RT matches anywhere in the
  value). A value can also be typed ("Add ..." in the dropdown). With
  matches / doesn't match, Enter takes the typed text; with is / isn't,
  Enter picks the first matching value and "Add ..." is there to click.
  Typed values are not checked against the list, so `is 'typo'` simply
  finds nothing.
- **Descriptions:** with RT-Extension-CFValueDescriptions installed, its
  filter labels the values `ExternalValuesForNames` returned as on the edit
  pages ("Not in ..." values, and every value of a source without the
  method, stay plain). The query gets the plain name.
- If a load or refresh fails, RT's error message is shown and the field
  stays as it was and usable; the next open or click tries again.
- RT's simple asset search form (`/Asset/Search/`) and the user admin
  search draw their CF dropdowns directly and aren't covered.

### Notes

- If the parent field isn't on the page, the child loads its full list (as
  RT shows all values when the parent is absent).
- The browser console shows htmx's own `htmx:sendAbort` /
  `htmx:afterRequest` error lines for requests aborted by rapid parent
  changes. That's htmx logging every aborted request; nothing failed.
- The server still finishes an aborted request (a browser can't cancel the
  work in progress).

## Install

```
RTPATH=/opt/rt6 perl Makefile.PL   # RTPATH defaults to /opt/rt if unset
make
make install                       # DESTDIR=/some/stage is supported
```

`Makefile.PL` checks that `$RTPATH` holds RT 6.0 or later, reads RT's
`$LocalPluginPath` from `lib/RT/Generated.pm` (relative paths are resolved
against `RTPATH`, as RT does), and installs `html/`, `lib/` and `static/` to
`<LocalPluginPath>/RT-Extension-RefreshExternalCF/` — normally
`$RTPATH/local/plugins/…`. Nothing goes into Perl's own library or man
directories. `make uninstall` removes that directory.

Without make, copy the same three directories there by hand.

In `RT_SiteConfig.pm`:

```perl
Plugin('RT::Extension::RefreshExternalCF');

# Optional: only these CFs (names or ids) get a button. Default: all eligible.
# Set( @RefreshExternalCFFields, 'Department', 42 );

# Optional: lazy-load these CFs (see "Lazy loading").
# Set( %RefreshExternalCFLazy, 'Orders' => 'focus', 'Big List' => 'visible' );
```

Clear the Mason cache (`rm -rf /opt/rt6/var/mason_data/obj`) and restart.

## Caching in your source class (optional)

RT doesn't cache external values across requests — `CachedCustomFieldValues`
only memoizes within one request — so a re-render already calls
`ExternalValues` again. If *your* class caches, add the clearing method
paired with each fetch it caches (see "Source class API"); they're called
only when a refresh button is clicked, never for lazy loads:

```perl
sub ClearCache {
    my $self = shift;
    delete $MY_CACHE{ $self->{'__external_cf'} };   # CF id
}
sub ClearCacheForCategories {
    my ( $self, $categories ) = @_;
    delete $MY_CACHE_BY_CATEGORY{ $self->{'__external_cf'} }{$_} for @$categories;
}
```

## Notes / limits

- Radio-list and checkbox render types are left alone (no button).
- Other forms can use the button too: anything that asks for a field's
  edit component through RT's `EditComponentName` callback (as
  `/Elements/EditCustomField` does) gets the wrapper, which takes the same
  arguments as `EditCustomFieldSelect`, including its own input `Name`. A
  name in RT's form for custom fields (`...<id>-Values`) must belong to
  the field being refreshed; any other name is accepted as long as it is
  the `Name` the field was drawn with (it isn't one of RT's custom field
  inputs, so nothing can be saved to a field through it by normal RT
  workflows).
- If the current value is no longer returned by the source, it won't be
  selected after refresh — same as a normal page load; saving the form would
  then clear it.
- Refreshing a cascade **child** causes RT's cascade code to fire the
  parent's `change` again, which re-filters any *sibling* children too.
- Nothing is saved by the refresh; it's a read-only GET.

# AI

This extension was coded with assistance from Claude & manually reviewed.

## Tests

`claude-tests/` has Playwright tests that run against a live RT 6 with only
this extension installed, using their own fixture and test data sources
(`setup.pl`): the refresh button, lazy loading, cascades, multi-value
parents, failures, the Query Builder, and a comparison with stock RT. See
`claude-tests/README.md` for how to run them.

