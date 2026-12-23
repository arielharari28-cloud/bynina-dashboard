/**
 * fotos-web.js (dic 2026)
 * Qué foto muestra cada color en Tienda Nube, para la pestaña Web de la app de fábrica.
 * Lo llama sync.js con los productos que ya bajó: no hace pedidos extra a Tienda Nube.
 * Escribe SOLO en "web_fotos/tienda" (las marcas de Noe viven aparte, en "web_fotos/marcas").
 *
 * Sin foto asignada, la API manda image_id vacío y la tienda muestra la primera foto del producto.
 * Un color tiene foto propia si la tiene asignada y ningún otro color tiene asignada la misma,
 * o si muestra la primera foto y es el único que la usa.
 */
const RUTA = "web_fotos/tienda";
const txt = (v) => (v && typeof v === "object" ? v.es || Object.values(v)[0] : v) || null;

function masUsado(ids) {
  const n = new Map();
  ids.filter(Boolean).forEach((i) => n.set(i, (n.get(i) || 0) + 1));
  return [...n.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || null;
}

function armarFotosWeb(products, previo = {}, hoy = new Date().toISOString().slice(0, 10)) {
  const antes = new Map();
  (previo?.items || []).forEach((p) => p && (p.cols || []).forEach((c) => c && c.d && antes.set(`${p.id}|${c.c}`, c.d)));
  const items = [];
  let sinAsignar = 0;
  products.forEach((p) => {
    const srcs = new Map((p.images || []).map((i) => [i.id, i.src]));
    const primera = p.images?.[0]?.id || null;
    const cols = new Map();
    (p.variants || []).forEach((v) => {
      const c = txt(v.values?.[0]) || "Único";
      const o = cols.get(c) || { c, s: 0, ids: [] };
      o.s += Math.max(0, Number(v.stock) || 0);
      o.ids.push(v.image_id && srcs.has(v.image_id) ? v.image_id : null);
      cols.set(c, o);
    });
    if (![...cols.values()].some((o) => o.s > 0)) return;
    const lista = [...cols.values()].map((o) => {
      const propia = masUsado(o.ids);
      if (!propia) sinAsignar++;
      return { c: o.c, s: o.s, a: !!propia, f: propia || primera };
    });
    const usos = new Map();
    const asignados = new Map();
    lista.forEach((o) => {
      if (!o.f) return;
      usos.set(o.f, (usos.get(o.f) || 0) + 1);
      if (o.a) asignados.set(o.f, (asignados.get(o.f) || 0) + 1);
    });
    const sku = (p.variants || []).map((v) => v.sku).find(Boolean) || "";
    items.push({
      id: p.id,
      code: String(sku).split("|")[0].trim(),
      name: txt(p.name) || "",
      pub: p.published !== false,
      cols: lista.map((o) => {
        const falta = !o.f || (o.a ? asignados.get(o.f) > 1 : usos.get(o.f) > 1);
        return {
          c: o.c,
          s: o.s,
          a: o.a,
          f: o.f || null,
          u: (o.f && srcs.get(o.f)) || null,
          falta,
          d: falta ? antes.get(`${p.id}|${o.c}`) || hoy : null,
        };
      }),
    });
  });
  return { items, sinAsignar };
}

async function guardarFotosWeb(db, products) {
  const previo = (await db.ref(RUTA).once("value")).val() || {};
  const { items, sinAsignar } = armarFotosWeb(products, previo);
  await db.ref(RUTA).set({ actualizado: new Date().toISOString(), items });
  const cols = items.filter((p) => p.pub).flatMap((p) => p.cols).filter((c) => c.s > 0);
  console.log(
    `Fotos web: ${items.length} productos con stock, ${cols.length} colores publicados con stock, ` +
      `${cols.filter((c) => c.falta).length} repiten foto; ${sinAsignar} colores sin image_id en la API.`
  );
}

module.exports = { armarFotosWeb, guardarFotosWeb };
