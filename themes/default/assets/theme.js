// Default theme scripts. Sections register via window.Storefront.registerSection(type, initFn) (spec §3A.8).
window.Storefront = window.Storefront || { sections: {}, registerSection(type, initFn) { this.sections[type] = initFn; } };

// Size guide modal (spec §7.4): <dialog> handles Escape-to-close and focus
// return natively. This init adds the unit toggle (remembered per visitor
// in localStorage + cookie), accessible tabs (click + arrow keys), and the
// selected-size column highlight.
window.Storefront.registerSection('size-guide-modal', function (dialog) {
  var UNIT_KEY = 'rarehaul-size-unit';
  var table = dialog.querySelector('.size-chart-table');
  var unitButtons = dialog.querySelectorAll('[data-unit]');

  function setUnit(unit) {
    if (!table) return;
    table.setAttribute('data-unit', unit);
    table.querySelectorAll('td[data-cm]').forEach(function (td) {
      td.textContent = unit === 'in' ? td.getAttribute('data-in') : td.getAttribute('data-cm');
    });
    unitButtons.forEach(function (b) {
      var active = b.getAttribute('data-unit') === unit;
      b.setAttribute('aria-pressed', active ? 'true' : 'false');
      b.classList.toggle('size-guide__unit--active', active);
    });
    try { localStorage.setItem(UNIT_KEY, unit); } catch (e) {}
    try { document.cookie = UNIT_KEY + '=' + unit + '; path=/; max-age=31536000'; } catch (e) {}
  }

  var saved = null;
  try { saved = localStorage.getItem(UNIT_KEY); } catch (e) {}
  if (saved === 'cm' || saved === 'in') setUnit(saved);
  else setUnit(dialog.getAttribute('data-default-unit') || 'cm');
  unitButtons.forEach(function (b) {
    b.addEventListener('click', function () { setUnit(b.getAttribute('data-unit')); });
  });

  var tabs = Array.prototype.slice.call(dialog.querySelectorAll('[role="tab"]'));
  function activateTab(tab, focus) {
    tabs.forEach(function (t) {
      var active = t === tab;
      t.setAttribute('aria-selected', active ? 'true' : 'false');
      t.tabIndex = active ? 0 : -1;
      var panel = dialog.querySelector('[data-panel="' + t.getAttribute('data-tab') + '"]');
      if (panel) panel.hidden = !active;
    });
    if (focus) tab.focus();
  }
  tabs.forEach(function (tab, i) {
    tab.addEventListener('click', function () { activateTab(tab, false); });
    tab.addEventListener('keydown', function (e) {
      var next = null;
      if (e.key === 'ArrowRight') next = tabs[(i + 1) % tabs.length];
      else if (e.key === 'ArrowLeft') next = tabs[(i - 1 + tabs.length) % tabs.length];
      else if (e.key === 'Home') next = tabs[0];
      else if (e.key === 'End') next = tabs[tabs.length - 1];
      if (next) { e.preventDefault(); activateTab(next, true); }
    });
  });

  function highlightSelectedSize(size) {
    if (!table || !size) return;
    table.querySelectorAll('th[data-size], td[data-size]').forEach(function (cell) {
      cell.classList.toggle('is-selected', cell.getAttribute('data-size') === size);
    });
  }
  document.addEventListener('click', function (e) {
    var pill = e.target.closest ? e.target.closest('[data-option="Size"]') : null;
    if (pill) highlightSelectedSize(pill.getAttribute('data-value'));
  });

  document.querySelectorAll('[data-size-guide-open]').forEach(function (trigger) {
    trigger.addEventListener('click', function (e) {
      e.preventDefault();
      var selected = document.querySelector('[data-option="Size"].size-pill--selected');
      if (selected) highlightSelectedSize(selected.getAttribute('data-value'));
      if (typeof dialog.showModal === 'function') dialog.showModal();
    });
  });
});

document.addEventListener('DOMContentLoaded', () => {
  document.querySelectorAll('[data-section-type]').forEach((el) => {
    const init = window.Storefront.sections[el.dataset.sectionType];
    if (init) { try { init(el); } catch (e) { console.error('Section error:', el.dataset.sectionType, e); } }
  });
});
