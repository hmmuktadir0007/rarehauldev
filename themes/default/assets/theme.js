// Default theme scripts. Sections register via window.Storefront.registerSection(type, initFn) (spec §3A.8).
window.Storefront = window.Storefront || { sections: {}, registerSection(type, initFn) { this.sections[type] = initFn; } };
document.addEventListener('DOMContentLoaded', () => {
  document.querySelectorAll('[data-section-type]').forEach((el) => {
    const init = window.Storefront.sections[el.dataset.sectionType];
    if (init) { try { init(el); } catch (e) { console.error('Section error:', el.dataset.sectionType, e); } }
  });
});
