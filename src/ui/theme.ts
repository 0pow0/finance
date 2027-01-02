/** Light or dark, as chosen on this phone. "auto" follows the iPhone. */
export type Theme = 'auto' | 'light' | 'dark';

const KEY = 'theme';

/** The bar with the clock has the color of the page: --bg in styles.css, and the same two colors in index.html. */
const BAR = { light: '#f3f4f8', dark: '#0b0d12' };

export function chosenTheme(): Theme {
  try {
    const saved = localStorage.getItem(KEY);
    return saved === 'light' || saved === 'dark' ? saved : 'auto';
  } catch {
    return 'auto';
  }
}

export function chooseTheme(theme: Theme) {
  try {
    if (theme === 'auto') localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, theme);
  } catch {
    // not persisted; fine
  }
  showTheme(theme);
}

export function showTheme(theme: Theme) {
  const root = document.documentElement;
  if (theme === 'auto') delete root.dataset.theme;
  else root.dataset.theme = theme;
  for (const meta of document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')) {
    meta.content = BAR[theme === 'auto' ? (meta.media.includes('dark') ? 'dark' : 'light') : theme];
  }
}
