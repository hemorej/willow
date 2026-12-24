// Responsive top-bar menu — on narrow viewports the secondary nav links
// (Check-in, CBT) and the reminders toggle collapse behind a kebab button.
// Wires up #nav-more-btn if the page has one; no-op otherwise.
(function () {
  const btn = document.getElementById('nav-more-btn');
  const cluster = btn && btn.closest('.nav-cluster');
  if (!btn || !cluster) return;

  function close() {
    cluster.classList.remove('nav-open');
    btn.setAttribute('aria-expanded', 'false');
  }

  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    const open = cluster.classList.toggle('nav-open');
    btn.setAttribute('aria-expanded', String(open));
  });

  document.addEventListener('click', (e) => {
    if (cluster.classList.contains('nav-open') && !cluster.contains(e.target)) close();
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') close();
  });
})();

// Back can restore a page from memory, private text included, after signing out.
// Hide pages as they are left, and show them again only if still signed in.
window.addEventListener('pagehide', (e) => {
  if (e.persisted) document.documentElement.style.visibility = 'hidden';
});
window.addEventListener('pageshow', async (e) => {
  if (!e.persisted) return;
  const res = await fetch('/api/csrf-token').catch(() => null);
  if (res?.ok) document.documentElement.style.visibility = '';
  else location.reload(); // redirects to the login page
});
