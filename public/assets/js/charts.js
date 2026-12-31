import { $, attr, html, icon, rtl, set, t } from './app.js';

/** Colours checked for colour-blind separation. A colour belongs to one meaning on every page. */
export const COLOR = { main: '#008a17', blue: '#257de0', orange: '#f47230', aqua: '#00b894', muted: '#8a94a6' };
const INK = '#5b6679', GRID = '#e8ecf2';
const { Chart } = window;
Chart.defaults.font.family = '"IBM Plex Sans Arabic", system-ui, sans-serif';
Chart.defaults.color = INK;
Chart.defaults.animation = matchMedia('(prefers-reduced-motion: reduce)').matches ? false : { duration: 350 };
Chart.defaults.maintainAspectRatio = false;
const live = new WeakMap();

/**
 * A chart in a card body with a table view of the same numbers.
 * type: line | bar | hbar. labels, series: [{ label, data, color }], format(value) for ticks, tooltips and the table.
 */
export function chart(el, { type, labels, series, format = String, height = 240, stacked = false }) {
  el = typeof el === 'string' ? $(el) : el;
  const flat = series.every((s) => s.data.every((v) => !v));
  if (!labels.length || flat) { set(el, html`<div class="empty small">${icon('chart-simple')}<p>${t('chart_empty')}</p></div>`); return; }
  set(el, html`<div class="chart-box"><button type="button" class="link" aria-expanded="false">${icon('table')}<span>${t('as_table')}</span></button><div class="chart" ${attr('style', `height:${height}px`)}><canvas role="img" aria-label="${series.map((s) => s.label).join(', ')}"></canvas></div><div class="table-wrap" hidden><table><thead><tr><th></th>${series.map((s) => html`<th class="num">${s.label}</th>`)}</tr></thead><tbody>${labels.map((l, i) => html`<tr><td>${l}</td>${series.map((s) => html`<td class="num">${s.data[i] == null ? '—' : format(s.data[i])}</td>`)}</tr>`)}</tbody></table></div></div>`);
  $('button', el).addEventListener('click', (e) => {
    const open = $('.table-wrap', el).hidden;
    $('.table-wrap', el).hidden = !open; $('.chart', el).hidden = open;
    e.currentTarget.setAttribute('aria-expanded', open);
    $('span', e.currentTarget).textContent = t(open ? 'as_chart' : 'as_table');
  });
  const horizontal = type === 'hbar', many = series.length > 1;
  const value = { stacked, beginAtZero: true, border: { display: false }, grid: { color: GRID, drawTicks: false }, ticks: { callback: (v) => format(v), maxTicksLimit: 6, padding: 8 }, reverse: horizontal && rtl(), position: horizontal ? 'bottom' : rtl() ? 'right' : 'left' };
  const names = { stacked, reverse: !horizontal && rtl(), border: { color: GRID }, grid: { display: false }, position: horizontal ? (rtl() ? 'right' : 'left') : 'bottom', ticks: { maxRotation: 0, autoSkip: !horizontal, autoSkipPadding: 14, callback(v) { const s = String(this.getLabelForValue(v)); return s.length > 26 ? `${s.slice(0, 25)}…` : s; } } };
  live.get(el)?.destroy();
  live.set(el, new Chart($('canvas', el), {
    type: type === 'line' ? 'line' : 'bar',
    data: { labels, datasets: series.map((s, i) => { const color = s.color ?? [COLOR.main, COLOR.blue, COLOR.orange][i]; return { label: s.label, data: s.data, borderColor: color, backgroundColor: type === 'line' ? `${color}1a` : color, borderWidth: type === 'line' ? 2 : 0, fill: type === 'line' && !many, cubicInterpolationMode: 'monotone', pointRadius: labels.length === 1 ? 4 : 0, pointHoverRadius: 5, pointHitRadius: 12, borderRadius: 4, maxBarThickness: 26 }; }) },
    options: {
      indexAxis: horizontal ? 'y' : 'x', interaction: { mode: 'index', intersect: false, axis: horizontal ? 'y' : 'x' },
      scales: horizontal ? { x: value, y: names } : { x: names, y: value },
      plugins: { legend: { display: many, rtl: rtl(), align: 'end', labels: { boxWidth: 10, boxHeight: 10, usePointStyle: true } }, tooltip: { rtl: rtl(), textDirection: rtl() ? 'rtl' : 'ltr', backgroundColor: '#0f1f3d', padding: 10, callbacks: { label: (c) => ` ${c.dataset.label}: ${format(horizontal ? c.parsed.x : c.parsed.y)}` } } },
    },
  }));
}
