// OZ-025 - README flake badge (static SVG, shields-like). Every dynamic string is XML-escaped; colours come from a fixed palette.
const COLORS = { green: '#3fb950', yellow: '#d29922', red: '#da3633', gray: '#6e7681' };
const MAX_TEXT = 40;

/** Escape for XML text AND attribute values; drops control characters. */
export function xmlEscape(s) {
  return String(s ?? '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\ufffe\uffff]/g, '')
    .replace(/[&<>"'`]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '`': '&#96;' }[c]));
}

const clean = (s) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_TEXT);
const width = (s) => Math.ceil([...s].length * 6.6) + 12;

/**
 * @param {{label?: string, message: string, color?: 'green'|'yellow'|'red'|'gray'}} o
 * @returns {string} SVG document
 */
export function renderBadge(o) {
  const label = clean(o.label ?? 'flaky tests');
  const message = clean(o.message);
  const fill = (Object.hasOwn(COLORS, o.color) ? COLORS[o.color] : COLORS.gray); // unknown colour name -> gray, never raw input
  const lw = width(label);
  const mw = width(message);
  const w = lw + mw;
  const aria = xmlEscape(`${label}: ${message}`);
  const l = xmlEscape(label);
  const m = xmlEscape(message);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="20" role="img" aria-label="${aria}">` +
    `<title>${aria}</title>` +
    `<clipPath id="r"><rect width="${w}" height="20" rx="3" fill="#fff"/></clipPath>` +
    `<g clip-path="url(#r)"><rect width="${lw}" height="20" fill="#555"/><rect x="${lw}" width="${mw}" height="20" fill="${fill}"/></g>` +
    `<g fill="#fff" text-anchor="middle" font-family="Verdana,Geneva,DejaVu Sans,sans-serif" font-size="11">` +
    `<text x="${lw / 2}" y="14">${l}</text><text x="${lw + mw / 2}" y="14">${m}</text></g></svg>\n`;
}

/** Badge for an analyze() result: counts non-quarantined flaky tests. */
export function badgeForStats(stats, { isQuarantinedFn = () => false, label } = {}) {
  if (!stats || !stats.summary || !stats.summary.runs) return renderBadge({ label, message: 'no data', color: 'gray' });
  const n = stats.tests.filter((t) => t.status === 'flaky' && !isQuarantinedFn(t.id)).length;
  return renderBadge({ label, message: n === 0 ? '0 flaky' : `${n} flaky`, color: n === 0 ? 'green' : n <= 3 ? 'yellow' : 'red' });
}
