import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import PDFDocument from 'pdfkit';
import { T, reason } from '../../public/assets/js/i18n.js';

const fonts = join(dirname(createRequire(import.meta.url).resolve('@fontsource/ibm-plex-sans-arabic/package.json')), 'files');
const NAVY = '#0f1f3d', INK = '#1c2536', MUTED = '#5d6b82', LINE = '#dfe5ee', GREEN = '#0b7a52';
const ARABIC = /[\u0600-\u06FF\u0750-\u077F\uFB50-\uFDFF\uFE70-\uFEFF]/;
const MIRROR = { '(': ')', ')': '(', '[': ']', ']': '[', '«': '»', '»': '«' };

/** pdfkit has no bidirectional text support, so lines are laid out here word by word. */
class Pdf {
  constructor(lang, layout = 'portrait') {
    this.rtl = lang === 'ar';
    this.lang = lang;
    this.doc = new PDFDocument({ size: 'A4', layout, margin: 36, bufferPages: true, info: { Producer: 'Smart Stock Manager' } });
    for (const [script, s] of [['ar', 'arabic'], ['en', 'latin']]) for (const [w, n] of [['', 400], ['B', 700]]) this.doc.registerFont(script + w, join(fonts, `ibm-plex-sans-arabic-${s}-${n}-normal.woff2`));
    this.left = 36;
    this.width = this.doc.page.width - 72;
    this.bottom = this.doc.page.height - 48;
    this.y = 36;
  }

  /** Splits text into words with their font; Arabic words are cut from attached Latin letters, digits and signs. */
  pieces(text, bold) {
    const out = [];
    for (const word of String(text).split(/\s+/).filter(Boolean)) {
      const parts = word.match(/[\u0600-\u06FF\u0750-\u077F\uFB50-\uFDFF\uFE70-\uFEFF]+|[^\u0600-\u06FF\u0750-\u077F\uFB50-\uFDFF\uFE70-\uFEFF]+/g);
      parts.forEach((p, i) => out.push({ text: p, font: (ARABIC.test(p) ? 'ar' : 'en') + (bold ? 'B' : ''), ar: ARABIC.test(p), glue: i > 0 }));
    }
    return out;
  }

  measure(ps, size) {
    let w = 0;
    ps.forEach((p, i) => {
      p.w = this.doc.font(p.font).fontSize(size).widthOfString(p.text);
      p.gap = i === 0 || p.glue ? 0 : size * 0.26;
      w += p.w + p.gap;
    });
    return w;
  }

  wrap(text, width, size, bold, maxLines) {
    const lines = [[]];
    let used = 0;
    const ps = this.pieces(text, bold);
    this.measure(ps, size);
    for (const p of ps) {
      const need = p.w + (lines.at(-1).length && !p.glue ? size * 0.26 : 0);
      if (used + need > width && lines.at(-1).length) {
        if (lines.length === maxLines) {
          const last = lines.at(-1);
          last.push({ text: '…', font: bold ? 'enB' : 'en', ar: false, glue: true });
          break;
        }
        lines.push([]); used = 0;
      }
      lines.at(-1).push(p); used += need;
    }
    return lines;
  }

  line(ps, x, y, width, { size, color, align }) {
    const total = this.measure(ps, size);
    const base = ps.some((p) => p.ar);
    const start = align === 'right' ? x + width - total : align === 'center' ? x + (width - total) / 2 : x;
    let order = ps;
    if (base) {
      // Right-to-left line: reverse everything, then put runs of Latin words and numbers back in reading order.
      order = [];
      for (let i = 0; i < ps.length;) {
        let j = i + 1;
        if (!ps[i].ar && /[A-Za-z0-9]/.test(ps[i].text)) while (j < ps.length && !ps[j].ar && /[A-Za-z0-9]/.test(ps[j].text)) j++;
        order.unshift(...ps.slice(i, j));
        i = j;
      }
    }
    let at = start;
    order.forEach((p, i) => {
      if (i) { const prev = order[i - 1]; const second = ps.indexOf(p) > ps.indexOf(prev) ? p : prev; at += second.glue ? 0 : size * 0.26; }
      const text = base && !p.ar && !/[A-Za-z0-9]/.test(p.text) ? [...p.text].reverse().map((ch) => MIRROR[ch] ?? ch).join('') : p.text;
      this.doc.font(p.font).fontSize(size).fillColor(color).text(text, at, y, { lineBreak: false });
      at += p.w;
    });
  }

  text(text, { x = this.left, width = this.width, size = 10, bold = false, color = INK, align, maxLines = 100, y = this.y } = {}) {
    const lines = this.wrap(text, width, size, bold, maxLines);
    lines.forEach((l, i) => l.length && this.line(l, x, y + i * size * 1.55, width, { size, color, align: align ?? (this.rtl ? 'right' : 'left') }));
    return lines.length * size * 1.55;
  }

  room(h) { if (this.y + h > this.bottom) { this.doc.addPage(); this.y = 36; return true; } return false; }
  para(text, opts = {}) { const size = opts.size ?? 10; this.room(size * 1.6); this.y += this.text(text, opts) + (opts.after ?? 4); }
  heading(text) { this.y += 8; this.room(60); this.para(text, { size: 12.5, bold: true, color: NAVY, after: 6 }); }

  cards(list) {
    const per = 4, gap = 8, w = (this.width - gap * (per - 1)) / per, h = 46;
    for (let i = 0; i < list.length; i += per) {
      this.room(h + gap);
      list.slice(i, i + per).forEach(([label, value], j) => {
        const x = this.rtl ? this.left + this.width - (j + 1) * w - j * gap : this.left + j * (w + gap);
        this.doc.roundedRect(x, this.y, w, h, 5).lineWidth(0.7).strokeColor(LINE).stroke();
        this.text(label, { x: x + 8, width: w - 16, y: this.y + 7, size: 8, color: MUTED, maxLines: 1 });
        this.text(value, { x: x + 8, width: w - 16, y: this.y + 21, size: 13, bold: true, maxLines: 1 });
      });
      this.y += h + gap;
    }
  }

  table(columns, rows) {
    const size = columns.length > 10 ? 6.5 : 8, pad = 4;
    const sum = columns.reduce((n, c) => n + c.width, 0);
    const ws = columns.map((c) => (c.width / sum) * this.width);
    const xs = []; let at = this.rtl ? this.left + this.width : this.left;
    for (const w of ws) { if (this.rtl) { at -= w; xs.push(at); } else { xs.push(at); at += w; } }
    const draw = (cells, head) => {
      const lines = cells.map((c, i) => Math.min(this.wrap(c, ws[i] - pad * 2, size, head, 3).length, 3));
      const h = Math.max(...lines) * size * 1.55 + pad * 2;
      if (this.room(h) && !head) draw(columns.map((c) => c.header), true);
      if (head) this.doc.rect(this.left, this.y, this.width, h).fill(NAVY);
      cells.forEach((c, i) => c !== '' && this.text(c, { x: xs[i] + pad, width: ws[i] - pad * 2, y: this.y + pad, size, bold: head, color: head ? '#fff' : INK, maxLines: 3 }));
      this.y += h;
      if (!head) this.doc.moveTo(this.left, this.y).lineTo(this.left + this.width, this.y).lineWidth(0.5).strokeColor(LINE).stroke();
    };
    draw(columns.map((c) => c.header), true);
    for (const r of rows) draw(r.map((v, i) => show(v, columns[i].type)), false);
    this.y += 6;
  }

  async end(footer) {
    const { count } = this.doc.bufferedPageRange();
    for (let i = 0; i < count; i++) {
      this.doc.switchToPage(i);
      this.doc.page.margins.bottom = 0;
      this.text(`${footer} · ${i + 1} / ${count}`, { y: this.doc.page.height - 30, size: 7.5, color: MUTED, align: 'center', maxLines: 1 });
    }
    const chunks = [];
    const done = new Promise((resolve, reject) => { this.doc.on('data', (c) => chunks.push(c)); this.doc.on('end', resolve); this.doc.on('error', reject); });
    this.doc.end();
    await done;
    return Buffer.concat(chunks);
  }
}

const nf = (d) => new Intl.NumberFormat('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
const show = (v, type) => (v == null ? '' : type === 'money' ? nf(2).format(v) : type === 'num' ? String(v) : type === 'int' ? nf(0).format(v) : String(v));

const footer = (lang, d) => T(lang, 'pdf.footer', { store: d.store ?? 'Smart Stock Manager', date: d.as_of.slice(0, 16).replace('T', ' ') });

export async function tablePdf(table) {
  const pdf = new Pdf(table.lang, table.columns.length > 7 ? 'landscape' : 'portrait');
  pdf.para(table.title, { size: 17, bold: true, color: NAVY });
  pdf.para([table.subtitle, table.today].filter(Boolean).join(' · '), { size: 9, color: MUTED, after: 10 });
  // Long explanations do not fit a printed column.
  const keep = table.columns.map((c, i) => [c, i]).filter(([c]) => c.key !== 'why' && c.key !== 'item_id');
  pdf.table(keep.map(([c]) => c), table.rows.map((r) => keep.map(([, i]) => r[i])));
  return pdf.end(footer(table.lang, table));
}

export async function reportPdf(report, lang, finance) {
  const pdf = new Pdf(lang);
  const t = (k, p) => T(lang, k, p);
  const money = (v) => (v == null ? t('na') : `${nf(0).format(v)} ${report.currency}`);
  const name = (r) => [r.name, r.variant].filter(Boolean).join(' - ');
  pdf.para(t(`rep.${report.type}`), { size: 18, bold: true, color: NAVY });
  pdf.para([report.store, report.start === report.end ? report.start : `${report.start} / ${report.end}`].filter(Boolean).join(' · '), { size: 9, color: MUTED, after: 10 });
  pdf.cards([
    [t('rep.orders'), String(report.sales.orders)], [t('rep.units'), String(report.sales.units)],
    ...(finance ? [[t('rep.revenue'), money(report.sales.revenue)], [t('rep.profit'), money(report.sales.profit)], [t('k.trapped'), money(report.capital.trapped)], [t('k.slow_capital'), money(report.capital.slow_capital)], [t('rep.restock_cost'), money(report.restock_total.cost)]] : []),
    [t('rep.returned'), String(report.sales.returned)],
  ]);
  const section = (title, list, columns, map) => {
    pdf.heading(title);
    if (list == null) pdf.para(t('rep.no_previous'), { color: MUTED, size: 9 });
    else if (!list.length) pdf.para(t('rep.none'), { color: MUTED, size: 9 });
    else pdf.table(columns.map(([key, width, type]) => ({ header: t(`col.${key}`), width, type })), list.map(map));
  };
  const f = (cols) => cols.filter((c) => finance || !c[3]);
  const make = (cols) => [f(cols), (r) => f(cols).map((c) => c[4](r))];
  const P = ['product', 40, 'text', false, name];
  section(t('rep.sold'), report.sold.slice(0, 20), ...make([P, ['units', 10, 'int', false, (r) => r.units], ['revenue', 14, 'money', true, (r) => r.revenue], ['profit', 14, 'money', true, (r) => r.profit], ['available', 10, 'int', false, (r) => r.available]]));
  section(t('rep.stockout'), report.stockout.slice(0, 20), ...make([P, ['available', 10, 'int', false, (r) => r.available], ['days_left', 12, 'int', false, (r) => r.days_left], ['stockout_date', 14, 'date', false, (r) => r.stockout_date]]));
  section(t('rep.restock'), report.restock.slice(0, 20), ...make([P, ['available', 10, 'int', false, (r) => r.available], ['quantity', 10, 'int', false, (r) => r.quantity], ['order_cost', 14, 'money', true, (r) => r.cost], ['buy_by', 14, 'date', false, (r) => r.buy_by]]));
  const idle = make([P, ['available', 10, 'int', false, (r) => r.available], ['idle_days', 12, 'int', false, (r) => r.idle_days], ['stock_value', 14, 'money', true, (r) => r.stock_value]]);
  section(t('rep.new_slow'), report.new_slow?.slice(0, 20) ?? null, ...idle);
  section(t('rep.new_dead'), report.new_dead?.slice(0, 20) ?? null, ...idle);
  pdf.heading(t('rep.actions'));
  const acts = [...report.actions.today, ...report.actions.week, ...report.actions.clearance].slice(0, 12);
  if (!acts.length) pdf.para(t('rep.none'), { color: MUTED, size: 9 });
  for (const a of acts) {
    pdf.para(name(a), { bold: true, size: 9.5, after: 1, color: GREEN });
    pdf.para(a.why.filter((w) => finance || !('money' in (w.p ?? {}))).map((w) => reason(lang, w, (v) => money(v))).join(' '), { size: 9, after: 6 });
  }
  return pdf.end(footer(lang, report));
}
