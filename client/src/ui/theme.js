/**
 * @typedef {object} Theme
 * @property {string} font CSS font family
 * @property {number|string} weight
 * @property {number} fontSize
 * @property {number} titleSize
 * @property {number} radius corner radius
 * @property {number} padding panel padding
 * @property {number} gap spacing between widgets
 * @property {number} rowHeight button / field height
 * @property {boolean} shadow draw a soft drop shadow under panels
 * @property {'smooth'|'pixel'} [style] 'pixel' draws bevelled, hard-edged widgets
 * @property {number} [bevel] pixel style: edge thickness in CSS px
 * @property {Record<string, string>} colors
 */

/** @type {Theme} */
export const defaultTheme = {
  font: 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif',
  weight: 600,
  fontSize: 16,
  titleSize: 24,
  radius: 10,
  padding: 18,
  gap: 10,
  rowHeight: 40,
  shadow: true,
  colors: {
    overlay: '#05070cb0',
    panel: '#131824f0',
    panelBorder: '#ffffff1c',
    title: '#ffffff',
    text: '#e6eaf2',
    dim: '#8a93a8',
    button: '#252c3c',
    buttonHover: '#313a50',
    buttonActive: '#1b2130',
    buttonText: '#e6eaf2',
    primary: '#4f7cff',
    primaryHover: '#6b92ff',
    primaryText: '#ffffff',
    field: '#0b0e15',
    fieldBorder: '#ffffff26',
    focus: '#86a8ff',
    selection: '#4f7cff55',
    danger: '#ff5d6c',
    success: '#4fd18b',
    track: '#ffffff1f',
    accent: '#4f7cff',
  },
};

/** Square, monospace, phosphor-green. */
export const retroTheme = createTheme(defaultTheme, {
  font: '"Courier New", ui-monospace, monospace',
  weight: 700,
  radius: 0,
  shadow: false,
  colors: {
    panel: '#001a0cf0', panelBorder: '#33ff99', title: '#66ffb3', text: '#99ffcc', dim: '#3c9a6c',
    button: '#003d1f', buttonHover: '#00592d', buttonActive: '#002614', buttonText: '#99ffcc',
    primary: '#33ff99', primaryHover: '#66ffb3', primaryText: '#001a0c', field: '#000d06', fieldBorder: '#33ff99',
    focus: '#ccffe6', accent: '#33ff99', track: '#33ff9933',
  },
});

/**
 * Chunky pixel-art menus: the built-in bitmap font, bevelled square widgets,
 * hard drop shadows. Font sizes should be multiples of 8 (8 = 1x).
 */
export const pixelTheme = createTheme(defaultTheme, {
  font: 'pixel',
  weight: 400,
  fontSize: 16,
  titleSize: 24,
  radius: 0,
  padding: 16,
  gap: 8,
  rowHeight: 40,
  shadow: false,
  style: 'pixel',
  bevel: 3,
  colors: {
    overlay: '#0b0914cc', panel: '#29224a', panelBorder: '#3f3570', outline: '#08060f',
    title: '#ffd166', text: '#f4f0e6', dim: '#9c95bd',
    button: '#45397a', buttonHover: '#5b4ba3', buttonActive: '#34295e', buttonText: '#f4f0e6',
    primary: '#e83f6f', primaryHover: '#ff5c8a', primaryText: '#ffffff',
    field: '#14101f', fieldBorder: '#08060f', focus: '#ffd166', selection: '#e83f6f77',
    danger: '#ff4d4d', success: '#5cdb5c', track: '#14101f', accent: '#2ec4b6',
  },
});

/**
 * Derive a theme: deep-merges overrides (including colors) onto base.
 * @param {Theme} base
 * @param {Partial<Omit<Theme,'colors'>> & {colors?: Record<string,string>}} overrides
 * @returns {Theme}
 */
export function createTheme(base, overrides) {
  return { ...base, ...overrides, colors: { ...base.colors, ...(overrides.colors || {}) } };
}
