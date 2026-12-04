/* RT::Extension::RefreshExternalCF
 *
 * The refresh button itself is pure htmx (see
 * /Elements/EditCustomFieldSelectRefreshable). RT's own htmx.onLoad
 * handlers take care of the swapped-in field: TomSelect initialization and,
 * if this field is a cascade *child*, re-binding to its parent.
 *
 * The one thing RT can't know about is a cascade *parent* being replaced:
 * child fields bound their "change" handler to the old parent <select>,
 * which is now gone. Re-bind those children to the new element here.
 */
htmx.onLoad(function (elt) {
    if (!elt || !elt.matches || !elt.matches('.refresh-external-cf')) return;

    var inputName = elt.getAttribute('data-input-name');
    if (!inputName) return;

    var parentInput = elt.querySelector('select[name="' + CSS.escape(inputName) + '"]');
    if (!parentInput) return;

    document.querySelectorAll('[data-cascade-based-on-name]').forEach(function (child) {
        if (elt.contains(child)) return;
        var basedOn = child.getAttribute('data-cascade-based-on-name');
        // RT matches with [name^="<based_on_name>"]
        if (!basedOn || inputName.indexOf(basedOn) !== 0) return;

        var childId = child.getAttribute('id');
        if (!childId) return;

        jQuery(parentInput).on('change', function () {
            filter_cascade_by_id(childId, jQuery(this).val());
        });
    });
});

/* Lock the field while its refresh is in flight.
 *
 * htmx collects request parameters (htmx:configRequest) before it fires
 * htmx:beforeRequest, so disabling the <select> here can't drop the current
 * selection from the request. TomSelect doesn't watch the underlying
 * select's "disabled" attribute, so use its own API.
 *
 * On success the whole wrapper is swapped out, so nothing to undo. If the
 * swap didn't happen (helper replied HX-Reswap: none, HTTP error, network
 * failure) the old wrapper is still in the document: unlock it.
 */
function refreshExternalCFWrapper(evt) {
    // detail.elt is the issuing element for beforeRequest, but the swap
    // target for beforeSwap; requestConfig.elt is always the issuer.
    var d   = evt.detail || {};
    var elt = ( d.requestConfig && d.requestConfig.elt ) || d.elt;
    if (!elt || !elt.matches || !elt.matches('.refresh-external-cf-button')) return null;
    return elt.closest('.refresh-external-cf');
}

function refreshExternalCFSetBusy(wrapper, busy) {
    wrapper.classList.toggle('refresh-external-cf-busy', busy);
    wrapper.setAttribute('aria-busy', busy ? 'true' : 'false');
    wrapper.querySelectorAll('.refresh-external-cf-input select:not([name$="-Complete"])').forEach(function (select) {
        if (select.tomselect) {
            if (busy) { select.tomselect.close(); select.tomselect.disable(); }
            else      { select.tomselect.enable(); }
        }
        else {
            select.disabled = busy;
        }
    });
}

/* Count requests in flight per field. With hx-sync="this:replace" a new
 * request (e.g. the parent changed again) aborts the previous one, and the
 * new request's beforeRequest fires *before* the aborted one's
 * afterRequest, so unlock only when nothing is left in flight. */
document.addEventListener('htmx:beforeRequest', function (evt) {
    var wrapper = refreshExternalCFWrapper(evt);
    if (!wrapper) return;
    wrapper._rexcfInFlight = (wrapper._rexcfInFlight || 0) + 1;
    refreshExternalCFSetBusy(wrapper, true);
});

document.addEventListener('htmx:afterRequest', function (evt) {
    var wrapper = refreshExternalCFWrapper(evt);
    if (!wrapper || !wrapper.isConnected) return;
    wrapper._rexcfInFlight = Math.max(0, (wrapper._rexcfInFlight || 1) - 1);
    if (!wrapper._rexcfInFlight) refreshExternalCFSetBusy(wrapper, false);
});

/* Never swap an error response into the field.
 *
 * RT 6's own htmx:beforeSwap handler (init.js) forces 4xx/5xx responses to
 * non-boosted GETs to be swapped in, so a failing widget shows RT's error
 * page. For this button that would replace the select with an error page,
 * while the CF's "-Magic" hidden input (rendered outside our wrapper) stays
 * behind, so saving the form would clear the field's value. This listener
 * is registered after RT's (our JS loads later), so it has the last word.
 * The afterRequest handler above then unlocks the untouched field.
 */
document.addEventListener('htmx:beforeSwap', function (evt) {
    if (!refreshExternalCFWrapper(evt)) return;
    var status = String(evt.detail.xhr.status);
    if (!/^[45]/.test(status)) return;

    evt.detail.shouldSwap = false;
    var catalog = (window.RT && RT.I18N && RT.I18N.Catalog) || {};
    var message = catalog['http_message_' + status] || catalog['http_message_' + status.charAt(0) + '00'];
    if (message && typeof alertError === 'function') alertError(escapeHTML(message));
});

/* Network errors: RT 6 (init.js) answers htmx:sendError on any GET by
 * reloading the whole page after 2 seconds, which would throw away the
 * user's unsaved edits on the form. For a refresh-button request, catch the
 * event in the capture phase on window (before it reaches RT's listener on
 * document), stop it there, and just show RT's network-error message. The
 * afterRequest handler (a separate event) still unlocks the field.
 */
window.addEventListener('htmx:sendError', function (evt) {
    if (!refreshExternalCFWrapper(evt)) return;
    evt.stopPropagation();
    var catalog = (window.RT && RT.I18N && RT.I18N.Catalog) || {};
    var message = catalog['http_message_network_get'] || catalog['http_message_network'];
    if (message && typeof alertError === 'function') alertError(escapeHTML(message));
}, true);

/* ------------------------------------------------------------------------
 * Lazy fields (%RefreshExternalCFLazy)
 *
 * A lazy field starts as a placeholder <select> holding only its current
 * value(s) (data-lazy-state="placeholder"); nothing was fetched from the
 * source. It loads through the same helper and button as a refresh, fired
 * with the custom "refresh-external-cf:load" event so the helper knows not
 * to drop caches:
 *
 *   mode "focus"    first mousedown/focus on the field
 *   mode "visible"  first time the field is on screen (hidden inline-edit
 *                   forms on the ticket Display page don't count)
 *
 * A lazy cascade *child* (data-scope-parent) also loads whenever its
 * parent's value changes, scoped to that value: the helper calls the
 * source's ExternalValuesForCategories and returns only those categories
 * (data-lazy-state="scoped"). If the source can't do that, the helper
 * returns the full list instead (data-lazy-state="loaded") and RT's own
 * cascade code takes over for that field.
 * --------------------------------------------------------------------- */

var REXCF_LOAD_EVENT = 'refresh-external-cf:load';
var rexcfOpenAfterLoad = {};    // input name -> open dropdown once loaded
var rexcfCorrections  = {};    // input name -> consecutive stale-response reloads

function rexcfState(wrapper) {
    return wrapper.getAttribute('data-lazy-state') || '';
}

function rexcfIsScopedChild(wrapper) {
    var state = rexcfState(wrapper);
    return wrapper.hasAttribute('data-scope-parent') && ( state === 'placeholder' || state === 'scoped' );
}

// The parent's visible inputs, found the way RT's cascade code does:
// [name^="<based_on_name>"], not hidden. One <select> (single or multiple),
// or several checkboxes/radios for a "List" render type.
function rexcfParentInputs(wrapper) {
    var prefix = wrapper.getAttribute('data-scope-parent');
    if (!prefix) return [];
    return Array.prototype.filter.call(
        document.querySelectorAll('[name^="' + CSS.escape(prefix) + '"]'),
        function (c) {
            return c.type !== 'hidden' && !c.classList.contains('hidden') && !c.disabled
                && /^(SELECT|INPUT)$/.test(c.tagName) && !wrapper.contains(c)
                && !/-(?:Complete|Groups|Magic)$/.test(c.name);    // RT's helper inputs
        });
}

// All values currently selected in the parent: every selected option of a
// (multi-)select, every checked checkbox/radio, or a text input's value.
function rexcfParentValues(inputs) {
    var values = [];
    inputs.forEach(function (input) {
        if (input.tagName === 'SELECT') {
            Array.prototype.forEach.call(input.options, function (o) { if (o.selected && o.value !== '') values.push(o.value); });
        }
        else if (input.type === 'checkbox' || input.type === 'radio') {
            if (input.checked && input.value !== '') values.push(input.value);
        }
        else if (input.value !== '') {
            values.push(input.value);
        }
    });
    return values.filter(function (v, i) { return values.indexOf(v) === i; });
}

// Order-insensitive key for a set of parent values (TomSelect reorders the
// selected <option>s, and checkbox order is irrelevant).
function rexcfValuesKey(values) {
    return JSON.stringify(values.slice().sort());
}

function rexcfScopedKey(wrapper) {
    try { return rexcfValuesKey(JSON.parse(wrapper.getAttribute('data-scope-values') || '[]')); }
    catch (e) { return null; }
}

function rexcfLoad(wrapper, options) {
    var button = wrapper.querySelector('.refresh-external-cf-button');
    if (!button) return;
    if (options && options.open) rexcfOpenAfterLoad[wrapper.getAttribute('data-input-name')] = true;
    htmx.trigger(button, REXCF_LOAD_EVENT);
}

// Tell the helper what kind of request this is, and for a lazy cascade
// child, which parent value to scope to. Runs before htmx:beforeRequest, so
// the field is still enabled and its own value is included.
document.addEventListener('htmx:configRequest', function (evt) {
    var wrapper = refreshExternalCFWrapper(evt);
    if (!wrapper) return;

    var trigger = evt.detail.triggeringEvent;
    evt.detail.parameters['Mode'] = trigger && trigger.type === REXCF_LOAD_EVENT ? 'load' : 'refresh';

    if (rexcfIsScopedChild(wrapper)) {
        var parents = rexcfParentInputs(wrapper);
        if (parents.length) {
            evt.detail.parameters['Scope'] = 1;
            evt.detail.parameters['ParentValue'] = rexcfParentValues(parents);
        }
        // No parent input on this page: load the full list, as RT would
        // show every value when the parent field isn't there.
    }
});

var rexcfObserver = 'IntersectionObserver' in window
    ? new IntersectionObserver(function (entries) {
          entries.forEach(function (entry) {
              if (!entry.isIntersecting) return;
              rexcfObserver.unobserve(entry.target);
              if (entry.target.isConnected && rexcfState(entry.target) === 'placeholder') rexcfLoad(entry.target);
          });
      })
    : null;

htmx.onLoad(function (elt) {
    if (!elt || !elt.querySelectorAll) return;
    var wrappers = [];
    if (elt.matches && elt.matches('.refresh-external-cf')) wrappers.push(elt);
    elt.querySelectorAll('.refresh-external-cf').forEach(function (w) { wrappers.push(w); });

    wrappers.forEach(function (wrapper) {
        var name = wrapper.getAttribute('data-input-name');

        // Just loaded because the user opened the placeholder: open it again.
        if (rexcfOpenAfterLoad[name] && rexcfState(wrapper) !== 'placeholder') {
            delete rexcfOpenAfterLoad[name];
            setTimeout(function () {
                var select = wrapper.querySelector('select.tomselected');
                if (select && select.tomselect && !wrapper.classList.contains('refresh-external-cf-busy')) {
                    select.tomselect.focus();
                    select.tomselect.open();
                }
            }, 0);
        }

        // A per-category field must match its parent's values *now*. Rapid
        // parent changes can lose a response: htmx swaps the first response
        // in, replacing the button that issued a second, still-running
        // request, whose response then targets a detached element. So if the
        // categories this field was built for differ from the parent's
        // current values, load again (bounded, in case a source keeps
        // answering for something else).
        if (rexcfState(wrapper) === 'scoped' && wrapper.hasAttribute('data-scope-parent')) {
            var parents = rexcfParentInputs(wrapper);
            if (parents.length) {
                var want = rexcfValuesKey(rexcfParentValues(parents));
                if (want !== rexcfScopedKey(wrapper)) {
                    var tries = rexcfCorrections[name] = (rexcfCorrections[name] || 0) + 1;
                    if (tries <= 3) {
                        setTimeout(function () { if (wrapper.isConnected) rexcfLoad(wrapper); }, 0);
                    }
                    return;
                }
                delete rexcfCorrections[name];
            }
        }

        if (rexcfState(wrapper) !== 'placeholder' || wrapper._rexcfWired) return;
        wrapper._rexcfWired = true;

        // Remember the parent value the page was rendered with, so a
        // "change" that doesn't change anything doesn't trigger a load.
        if (wrapper.hasAttribute('data-scope-parent')) {
            wrapper._rexcfParentAtLoad = rexcfValuesKey(rexcfParentValues(rexcfParentInputs(wrapper)));
        }

        if (wrapper.getAttribute('data-lazy-mode') === 'visible' && rexcfObserver) {
            rexcfObserver.observe(wrapper);
            return;
        }

        // "focus" (and "visible" without IntersectionObserver)
        var input = wrapper.querySelector('.refresh-external-cf-input');
        var onFirstUse = function (e) {
            if (rexcfState(wrapper) !== 'placeholder') return;
            input.removeEventListener('mousedown', onFirstUse, true);
            input.removeEventListener('focusin', onFirstUse, true);
            rexcfLoad(wrapper, { open: e.type === 'mousedown' });
        };
        input.addEventListener('mousedown', onFirstUse, true);
        input.addEventListener('focusin', onFirstUse, true);
    });
});

// Parent changed: reload each lazy child scoped to the new value. Delegated
// on document so it survives either field being swapped. TomSelect fires a
// bubbling native "change"; jQuery's .change() (used by RT's cascade code
// at page load) doesn't reach native listeners.
document.addEventListener('change', function (evt) {
    var target = evt.target;
    if (!target || !target.name || target.type === 'hidden') return;

    document.querySelectorAll('.refresh-external-cf[data-scope-parent]').forEach(function (wrapper) {
        if (!rexcfIsScopedChild(wrapper) || wrapper.contains(target)) return;
        var prefix = wrapper.getAttribute('data-scope-parent');
        if (target.name.indexOf(prefix) !== 0) return;

        // While a load is in flight, always issue a new one (hx-sync
        // replace aborts the old): the value on screen may be about to be
        // overwritten by that older response.
        var now = rexcfValuesKey(rexcfParentValues(rexcfParentInputs(wrapper)));
        if (wrapper._rexcfInFlight) {
            // fall through to load
        }
        else if (rexcfState(wrapper) === 'scoped') {
            if (now === rexcfScopedKey(wrapper)) return;
        }
        else if (now === wrapper._rexcfParentAtLoad) {
            return;
        }
        rexcfLoad(wrapper);
    });
});

// ---------------------------------------------------------------------------
// Search page (Query Builder). Each external Select field's value widget is
// a <select data-rexcf-search-cf> plus a refresh button next to it
// (/Elements/SelectCustomFieldValueRefreshable). Lazy fields start with
// data-rexcf-search-state="placeholder" and load on the first open.
//
// RT's "Select Custom Field" rows clone only the <select> (by name) from the
// field's hidden row, so clones get a copy of that row's button here.
// A refresh updates every loaded copy of the field on the page; placeholder
// copies keep waiting and use the fresh list when opened.
var rexcfSearchCache = {};   // CF id -> promise of the helper's HTML

function rexcfSearchSelects(cf) {
    return Array.prototype.slice.call(document.querySelectorAll('select[data-rexcf-search-cf="' + cf + '"]'));
}

// Our search selects don't carry "selectpicker", so RT doesn't initialize
// them; do it here with RT's own settings, always with a search box (so
// values can be typed, e.g. for "matches"), accepting typed values, and
// with the "Not in <source>" group kept last while filtering.
function rexcfSearchIsLike(select) {
    var row = select.closest('div.row');
    var op = row && row.querySelector('.rt-search-operator select');
    return !!op && /LIKE/.test(op.value);
}

function rexcfSearchInit(select) {
    if (!select.tomselect && typeof initializeSelectElement === 'function') {
        var cfg = (window.RT && RT.Config) || {};
        var limit = cfg.SelectLiveSearchLimit;
        cfg.SelectLiveSearchLimit = 0;
        try { initializeSelectElement(select); }
        finally { cfg.SelectLiveSearchLimit = limit; }
        var ts = select.tomselect;
        if (ts) {
            ts.settings.create = true;
            ts.settings.lockOptgroupOrder = true;
            // With "matches" / "doesn't match", Enter takes the typed text
            // (it usually also matches an existing value); with is / isn't,
            // Enter picks the first matching value as usual.
            var syncPrecedence = function () { ts.settings.addPrecedence = rexcfSearchIsLike(select); };
            ts.on('dropdown_open', syncPrecedence);
            ts.on('type', syncPrecedence);
        }
    }
    rexcfSearchDecorate(select);
}

function rexcfSearchDecorate(select) {
    var box = select.parentNode;
    if (!box) return;
    box.classList.add('rexcf-search');
    var cf = select.getAttribute('data-rexcf-search-cf');
    var button = box.querySelector('.rexcf-search-refresh');
    if (button) { box.appendChild(button); return; }   // keep it after the TomSelect wrapper
    var source = document.querySelector('.rexcf-search-refresh[data-rexcf-search-cf="' + cf + '"]');
    if (!source) return;
    button = source.cloneNode(true);
    button.disabled = false;
    button.classList.remove('htmx-request');
    box.appendChild(button);
}

function rexcfSearchBusy(select, on) {
    var ts = select.tomselect, box = select.parentNode;
    if (ts) { if (on) ts.lock(); else ts.unlock(); }
    if (!box) return;
    box.classList.toggle('refresh-external-cf-busy', on);
    var button = box.querySelector('.rexcf-search-refresh');
    if (button) { button.disabled = on; button.classList.toggle('htmx-request', on); }
}

function rexcfSearchFetch(select, mode) {
    var cf = select.getAttribute('data-rexcf-search-cf');
    if (mode === 'load' && rexcfSearchCache[cf]) return rexcfSearchCache[cf];
    var params = new URLSearchParams({ CustomField: cf, Name: select.name, Mode: mode });
    var p = fetch(select.getAttribute('data-rexcf-search-url') + '?' + params.toString(),
        { credentials: 'same-origin', headers: { 'X-Requested-With': 'XMLHttpRequest' } })
        .then(function (resp) {
            if (!resp.ok) throw new Error('HTTP ' + resp.status);
            return resp.text();
        });
    rexcfSearchCache[cf] = p;
    p.catch(function () { if (rexcfSearchCache[cf] === p) delete rexcfSearchCache[cf]; });
    return p;
}

// Replace one copy of the field with the fresh <select>, keeping its own
// name and selection.
function rexcfSearchSwap(select, html, open) {
    if (!select.isConnected) return;
    var tmp = document.createElement('div');
    tmp.innerHTML = html;
    var fresh = tmp.querySelector('select[data-rexcf-search-cf]');
    if (!fresh) throw new Error('no select in response');

    var ts = select.tomselect;
    var current = ts ? ts.getValue() : select.value;
    if (Array.isArray(current)) current = current[0] || '';
    // Mark the current value in the markup (attribute, not just the
    // property: TomSelect reads the markup).
    var found = false;
    Array.prototype.forEach.call(fresh.options, function (o) {
        var on = !found && o.value === current;
        if (on) { o.setAttribute('selected', 'selected'); found = true; }
        else o.removeAttribute('selected');
        o.selected = on;
    });
    fresh.name = select.name;
    if (select.id) fresh.id = select.id; else fresh.removeAttribute('id');

    var hadFocus = ts && ts.wrapper.contains(document.activeElement);
    var box = select.parentNode;
    if (ts) ts.destroy();
    select.replaceWith(fresh);
    rexcfSearchInit(fresh);
    rexcfSearchBusy(fresh, false);

    var nts = fresh.tomselect;
    // A typed value (not in the list) is kept as a typed entry.
    if (nts && current && !found) {
        nts.addOption({ value: current, text: current });
        nts.setValue(current, true);
    }
    if (nts && (open || hadFocus)) {
        nts.focus();
        if (open) nts.open();
    }
}

function rexcfSearchFailed(selects, err) {
    selects.forEach(function (s) { if (s.isConnected) rexcfSearchBusy(s, false); });
    if (typeof alertError === 'function') alertError(escapeHTML('Unable to refresh values'));
    if (window.console) console.warn('[rexcf] search values failed', err);
}

// First open of a lazy placeholder.
function rexcfSearchLoad(select, open) {
    if (select.getAttribute('data-rexcf-search-state') !== 'placeholder') return;
    select.setAttribute('data-rexcf-search-state', 'loading');
    rexcfSearchBusy(select, true);
    rexcfSearchFetch(select, 'load').then(function (html) {
        rexcfSearchSwap(select, html, open);
    }).catch(function (err) {
        select.setAttribute('data-rexcf-search-state', 'placeholder');
        rexcfSearchFailed([select], err);
    });
}

// Refresh button: one request, then every loaded copy of the field.
function rexcfSearchRefresh(select) {
    var cf = select.getAttribute('data-rexcf-search-cf');
    var targets = rexcfSearchSelects(cf).filter(function (s) {
        return s === select || s.getAttribute('data-rexcf-search-state') === 'loaded';
    });
    targets.forEach(function (s) { rexcfSearchBusy(s, true); });
    rexcfSearchFetch(select, 'refresh').then(function (html) {
        targets.forEach(function (s) { rexcfSearchSwap(s, html, false); });
    }).catch(function (err) { rexcfSearchFailed(targets, err); });
}

['mousedown', 'focusin'].forEach(function (type) {
    document.addEventListener(type, function (evt) {
        var wrapper = evt.target && evt.target.closest && evt.target.closest('.ts-wrapper');
        if (!wrapper) return;
        var select = wrapper.previousElementSibling;
        if (!select || !select.matches('select[data-rexcf-search-cf][data-rexcf-search-state="placeholder"]')) return;
        if (type === 'mousedown') evt.preventDefault();   // open once the list is in
        rexcfSearchLoad(select, type === 'mousedown');
    }, true);
});

document.addEventListener('click', function (evt) {
    var button = evt.target && evt.target.closest && evt.target.closest('.rexcf-search-refresh');
    if (!button || button.disabled) return;
    evt.preventDefault();
    var select = button.parentNode && button.parentNode.querySelector('select[data-rexcf-search-cf]');
    if (select) rexcfSearchRefresh(select);
});

// After RT's own handler has copied the field's <select> into a "Select
// Custom Field" row, add the button (or drop our layout if another field
// was picked).
document.addEventListener('change', function (evt) {
    var t = evt.target;
    if (!t || !t.name || t.name.indexOf('SelectCustomField') !== 0 || !t.closest('form[name=BuildQuery]')) return;
    setTimeout(function () {
        var row = t.closest('div.row');
        var box = row && row.querySelector('div.rt-search-value');
        if (!box) return;
        var select = box.querySelector('select[data-rexcf-search-cf]');
        if (select) {
            if (select.getAttribute('data-rexcf-search-state') === 'loading')
                select.setAttribute('data-rexcf-search-state', 'placeholder');   // copied mid-load
            rexcfSearchInit(select);
            // RT re-creates the operator dropdown from a copy whose selected
            // option TomSelect had moved to the end; restore our order.
            var op = row.querySelector('.rt-search-operator select');
            if (op && op.tomselect && op.tomselect.options['NOT LIKE']) {
                ['=', '!=', 'LIKE', 'NOT LIKE'].forEach(function (v, i) {
                    if (op.tomselect.options[v]) op.tomselect.options[v].$order = i + 1;
                });
                op.tomselect.clearCache();
            }
        }
        else {
            box.classList.remove('rexcf-search', 'refresh-external-cf-busy');
        }
    }, 0);
});

htmx.onLoad(function (elt) {
    (elt.querySelectorAll ? elt : document).querySelectorAll('select[data-rexcf-search-cf]').forEach(rexcfSearchInit);
});
