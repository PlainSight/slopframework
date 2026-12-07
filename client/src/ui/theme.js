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
 * Derive a theme: deep-merges overrides (including colors) onto base.
 * @param {Theme} base
 * @param {Partial<Omit<Theme,'colors'>> & {colors?: Record<string,string>}} overrides
 * @returns {Theme}
 */
export function createTheme(base, overrides) {
  return { ...base, ...overrides, colors: { ...base.colors, ...(overrides.colors || {}) } };
}
