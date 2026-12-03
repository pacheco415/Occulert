(() => {
  const root = document.documentElement;
  let theme;
  try {
    theme = localStorage.getItem('occulert-theme');
  } catch {
    // Storage can be unavailable in a restricted browser.
  }
  if (theme !== 'light' && theme !== 'dark') {
    theme = window.matchMedia?.('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  }
  root.dataset.initialTheme = '';
  root.dataset.theme = theme;
  document.addEventListener('DOMContentLoaded', () => {
    requestAnimationFrame(() => requestAnimationFrame(() => {
      delete root.dataset.initialTheme;
    }));
  }, { once: true });
})();
