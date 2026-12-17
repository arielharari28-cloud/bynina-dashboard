// Resumen para Claude (fase 1: ventas web, stock y local).
// Corre después de sync.js en el mismo robot. Lee lo que ya está en Firebase
// y deja archivos chicos en el repo PRIVADO bynina-datos, para que Claude
// pueda consultarlos desde cualquier chat (también desde el celular).
// Si algo falla acá, el Dashboard no se entera: este paso es aparte.

const admin = require("firebase-admin");

const REPO = process.env.DATOS_REPO || "arielharari28-cloud/bynina-datos";
const TOKEN = process.env.DATOS_TOKEN;

const fmtMoney = (n) => "$" + Math.round(n || 0).toLocaleString("es-AR");
const fmtNum = (n) => Math.round(n || 0).toLocaleString("es-AR");
const pct = (a, b) => (b ? Math.round(((a - b) / b) * 100) : null);
const fechaAR = (d) =>
  new Date(d).toLocaleString("es-AR", { timeZone: "America/Argentina/Buenos_Aires", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });

function initFirebase() {
  const serviceAccount = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT);
  admin.initializeApp({ credential: admin.credential.cert(serviceAccount), databaseURL: process.env.FIREBASE_DB_URL });
  return admin.database();
}

// ---------- Armado ----------
function armarProductos(dash) {
  return (dash.productos || []).map((p) => {
    const vp = p.ventasPorPeriodo || {};
    const v7 = vp["7dias"] || {}, v30 = vp["30dias"] || {};
    return {
      id: p.id,
      nombre: p.producto,
      categoria: p.categoria,
      publicado: p.publicado,
      stockWeb: p.stockTotal || 0,
      u7: v7.unidades || 0,
      f7: v7.facturacion || 0,
      u30: v30.unidades || 0,
      f30: v30.facturacion || 0,
      ultimaVenta: (p.ventasTotales || {}).ultimaVenta || null,
      // color / talle: stock web y unidades vendidas en 30 días
      variantes: (p.variantes || []).map((x) => {
        const vend = (v30.variantesVendidas || []).find((y) => y.color === (x.color || "Sin color") && y.talle === (x.talle || "Sin talle"));
        return { c: x.color || null, t: x.talle || null, stock: x.stock || 0, u30: vend ? vend.unidades : 0 };
      }),
    };
  });
}

function armarLocal(cargas) {
  const lista = Object.entries(cargas || {})
    .map(([id, c]) => ({ id, ...c }))
    .filter((c) => c && c.desde && c.hasta && c.items)
    .sort((a, b) => (a.hasta < b.hasta ? 1 : -1));
  return lista.slice(0, 6).map((c) => ({
    desde: c.desde,
    hasta: c.hasta,
    unidades: c.items.reduce((s, i) => s + (i.u || 0), 0),
    facturacion: c.items.reduce((s, i) => s + (i.f || 0), 0),
    items: c.items.map((i) => ({ k: i.k, d: i.d, u: i.u || 0, f: i.f || 0, colores: i.c || [] })),
  }));
}

function armarResumen(dash, productos, local, stockLocal, plataMes) {
  const k = dash.kpisPorPeriodo || {};
  const hoy = k.hoy || {}, ayer = k.ayer || {}, s7 = k["7dias"] || {}, s30 = k["30dias"] || {};
  const L = [];
  L.push(`# Resumen By Nina — actualizado ${fechaAR(dash.actualizado)}`);
  L.push("");
  L.push("Datos de la tienda web (Tienda Nube), del local (cargas de Ninox) y del stock. Lo arma el robot del Dashboard cada hora.");
  L.push("Detalle por artículo en productos.json, local en local.json y stock del local en stock-local.json.");
  L.push("");
  L.push("## Ventas web");
  const linea = (nom, x) => {
    const p = pct(x.facturacionTotal, x.facturacionAnterior);
    return `- ${nom}: ${fmtNum(x.pedidos)} pedidos · ${fmtNum(x.unidadesVendidas)} u · ${fmtMoney(x.facturacionTotal)} · ticket ${fmtMoney(x.ticketPromedio)}` +
      (p === null ? "" : ` · ${p >= 0 ? "+" : ""}${p}% vs período anterior`);
  };
  L.push(linea("Hoy", hoy));
  L.push(linea("Ayer", ayer));
  L.push(linea("Últimos 7 días", s7));
  L.push(linea("Últimos 30 días", s30));
  // mismo día de la semana pasada
  const pd = dash.porDia || {};
  const hoyKey = new Date().toLocaleDateString("en-CA", { timeZone: "America/Argentina/Buenos_Aires" });
  const semPas = new Date(new Date(hoyKey + "T12:00:00Z").getTime() - 7 * 86400000).toISOString().slice(0, 10);
  if (pd[semPas]) L.push(`- Mismo día de la semana pasada (${semPas.split("-").reverse().slice(0, 2).join("/")}), día completo: ${fmtNum(pd[semPas].unidades)} u · ${fmtMoney(pd[semPas].facturacion)}`);
  L.push("");

  const meses = Object.keys(plataMes || {}).sort().reverse().slice(0, 13);
  if (meses.length) {
    L.push("## Web por mes: prendas y envío por separado (se actualiza una vez por día)");
    L.push("Facturación de Tienda Nube = prendas (ya con descuentos) + envío que paga la clienta.");
    meses.forEach((m) => {
      const x = plataMes[m];
      L.push(`- ${m}: ${fmtNum(x.ventas)} ventas · prendas ${fmtMoney(x.prendas)} · descuentos ${fmtMoney(x.descuentos)} · envío cobrado ${fmtMoney(x.envioCobrado)} (${fmtNum(x.conEnvioPago)} ventas) · costo de envío ${fmtMoney(x.envioCosto)} · total ${fmtMoney(x.total)}`);
    });
    L.push("");
  }

  L.push("## Más vendidos web — últimos 7 días");
  productos.filter((p) => p.u7 > 0).sort((a, b) => b.u7 - a.u7).slice(0, 15)
    .forEach((p, i) => L.push(`${i + 1}. ${p.nombre} — ${p.u7} u · ${fmtMoney(p.f7)} · stock web ${p.stockWeb}`));
  L.push("");

  L.push("## Por categoría — últimos 7 días");
  ((dash.porCategoriaPorPeriodo || {})["7dias"] || []).slice(0, 12)
    .forEach((c) => L.push(`- ${c.categoria || c.nombre}: ${fmtNum(c.unidades)} u · ${fmtMoney(c.facturacion)}`));
  L.push("");

  L.push("## Agotados que venden (color/talle en 0 que vendió en 30 días)");
  const agot = [];
  productos.forEach((p) => p.variantes.forEach((v) => { if (v.stock <= 0 && v.u30 > 0) agot.push({ p: p.nombre, v, u: v.u30 }); }));
  agot.sort((a, b) => b.u - a.u).slice(0, 25)
    .forEach((a) => L.push(`- ${a.p} · ${[a.v.c, a.v.t].filter(Boolean).join(" ")} — vendió ${a.u} u en 30 días`));
  if (!agot.length) L.push("- Ninguno.");
  L.push("");

  L.push("## Mucho stock y poca venta (más de 30 u en web, 2 u o menos en 30 días)");
  productos.filter((p) => p.publicado !== false && p.stockWeb > 30 && p.u30 <= 2).sort((a, b) => b.stockWeb - a.stockWeb).slice(0, 15)
    .forEach((p) => L.push(`- ${p.nombre} — stock ${p.stockWeb} · vendió ${p.u30} u en 30 días`));
  L.push("");

  L.push("## Local (Avellaneda) — cargas de Ninox");
  if (!local.length) L.push("- Todavía no hay cargas.");
  local.slice(0, 4).forEach((c) => L.push(`- ${c.desde.split("-").reverse().join("/")} al ${c.hasta.split("-").reverse().join("/")}: ${fmtNum(c.unidades)} u` + (c.facturacion ? ` · ${fmtMoney(c.facturacion)}` : "")));
  if (local[0]) {
    L.push("");
    L.push(`Más vendidos del local en la última carga (${local[0].desde.split("-").reverse().join("/")} al ${local[0].hasta.split("-").reverse().join("/")}):`);
    [...local[0].items].sort((a, b) => b.u - a.u).slice(0, 15).forEach((i, n) => L.push(`${n + 1}. ${i.d || i.k} (${i.k}) — ${i.u} u`));
  }
  L.push("");
  if (stockLocal) {
    L.push(`## Stock Ninox (planilla del ${String(stockLocal.fecha || "").split("-").reverse().join("/")})`);
    L.push(`- Nina (fábrica): ${fmtNum(stockLocal.n)} u · Avellaneda: ${fmtNum(stockLocal.a)} u · ${fmtNum(stockLocal.articulos)} artículos`);
  }
  return L.join("\n") + "\n";
}

// ---------- GitHub (repo privado) ----------
async function gh(path, opts = {}) {
  const r = await fetch(`https://api.github.com/repos/${REPO}/${path}`, {
    ...opts,
    headers: { Authorization: `Bearer ${TOKEN}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", ...(opts.headers || {}) },
  });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`GitHub ${r.status}: ${await r.text()}`);
  return r.json();
}

async function subir(nombre, contenido) {
  const actual = await gh(`contents/${nombre}`);
  const b64 = Buffer.from(contenido, "utf8").toString("base64");
  if (actual && actual.content && actual.content.replace(/\n/g, "") === b64) return "sin cambios";
  await gh(`contents/${nombre}`, {
    method: "PUT",
    body: JSON.stringify({ message: `Actualiza ${nombre}`, content: b64, ...(actual ? { sha: actual.sha } : {}) }),
  });
  return "subido";
}

async function main() {
  if (!TOKEN) { console.log("Falta DATOS_TOKEN: no se arma el resumen."); return; }
  const db = initFirebase();
  const [dash, cargas, stockLocal, plataMes] = await Promise.all(
    ["dashboard", "dashboard_local_cargas", "dashboard_stock/actual", "dashboard_marketing/plataMes"].map((p) => db.ref(p).once("value").then((s) => s.val()))
  );
  await admin.app().delete();
  if (!dash) throw new Error("No hay datos en dashboard.");

  const productos = armarProductos(dash);
  const local = armarLocal(cargas);
  const archivos = {
    "resumen.md": armarResumen(dash, productos, local, stockLocal, plataMes),
    "productos.json": JSON.stringify({ actualizado: dash.actualizado, productos }),
    "local.json": JSON.stringify({ cargas: local }),
    "stock-local.json": JSON.stringify(stockLocal ? { fecha: stockLocal.fecha, n: stockLocal.n, a: stockLocal.a, items: (stockLocal.items || []).filter(Boolean).map((i) => ({ k: i.k, d: i.d, n: i.n || 0, a: i.a || 0, v: i.v || undefined })) } : {}),
  };
  for (const [nombre, contenido] of Object.entries(archivos)) {
    console.log(`${nombre}: ${await subir(nombre, contenido)}`);
  }
}

if (require.main === module) {
  main().catch((e) => { console.error(e); process.exit(1); });
}
module.exports = { armarProductos, armarLocal, armarResumen };
