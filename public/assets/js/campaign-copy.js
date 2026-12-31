/** Ready-to-use promotional text built from the real product, price and stock. Prices are in the store currency. */
const AR = {
  clearance: (v) => [`تصفية نهائية: ${v.name}`, `${v.name} بسعر ${v.price} بدل ${v.old}، خصم ${v.percent}%. متبقي ${v.units} قطعة، والعرض ينتهي بنفاد الكمية.`],
  limited_offer: (v) => [`عرض لفترة محدودة على ${v.name}`, `لمدة 72 ساعة: ${v.name} بسعر ${v.price} بدل ${v.old}. وفّر ${v.saving} على كل قطعة.`],
  bogo: (v) => [`قطعة والثانية هدية: ${v.name}`, `اشتر ${v.name} بسعر ${v.old} واحصل على قطعة ثانية مجانًا. الكمية المتاحة ${v.units} قطعة.`],
  bundle: (v) => [`${v.name} مع ${v.mate}`, `خذ الاثنين معًا بسعر ${v.bundle} بدل ${v.separate}: ${v.mate} ومعه ${v.name}.`],
  special_customer: (v) => [`عرض خاص لعملائنا`, `شكرًا لثقتك. لك ${v.name} بسعر ${v.price} بدل ${v.old}. العرض مخصص للعملاء السابقين.`],
  retargeting: (v) => [`${v.name} ما زال متوفرًا`, `أعجبك ${v.name}؟ متوفر الآن بسعر ${v.price} بدل ${v.old}، والمتبقي ${v.units} قطعة.`],
};
const EN = {
  clearance: (v) => [`Final clearance: ${v.name}`, `${v.name} is now ${v.price}, down from ${v.old} (${v.percent}% off). ${v.units} left, and the offer ends when they are gone.`],
  limited_offer: (v) => [`Limited-time offer on ${v.name}`, `For 72 hours: ${v.name} for ${v.price} instead of ${v.old}. Save ${v.saving} on each one.`],
  bogo: (v) => [`Buy one, get one free: ${v.name}`, `Buy ${v.name} for ${v.old} and get a second one free. ${v.units} pieces available.`],
  bundle: (v) => [`${v.name} with ${v.mate}`, `Get both for ${v.bundle} instead of ${v.separate}: ${v.mate} together with ${v.name}.`],
  special_customer: () => ['An offer for our customers', ''],
  retargeting: (v) => [`${v.name} is still available`, `Liked ${v.name}? It is in stock for ${v.price}, down from ${v.old}, with ${v.units} left.`],
};
EN.special_customer = (v) => ['An offer for our customers', `Thank you for shopping with us. ${v.name} is yours for ${v.price} instead of ${v.old}. This offer is for past customers only.`];

/** [{ type, title, text }], the recommended type first. BOGO appears only when half price still covers the cost. */
export function campaigns(lang, plan, name, money) {
  const s = (k) => plan.strategies.find((x) => x.key === k);
  const d = s('discount'), b = s('bundle'), c = s('campaign');
  if (!d || !c) return [];
  const v = {
    name, units: plan.units, percent: d.percent, price: money(d.all.price), old: money(plan.original_price), saving: money(plan.original_price - d.all.price),
    mate: b ? [b.with.name, b.with.variant].filter(Boolean).join(' - ') : '', bundle: b && money(b.all.price), separate: b && money(b.separate_price),
  };
  const types = [...new Set([c.type, ...(d.percent > 0 ? ['clearance', 'limited_offer', 'special_customer', 'retargeting'] : []), ...(b && b.percent > 0 ? ['bundle'] : [])])];
  return types.map((type) => { const [title, text] = (lang === 'ar' ? AR : EN)[type](v); return { type, title, text }; });
}
