// Historial permanente de ventas web (Tienda Nube).
// El Dashboard solo guarda los últimos 95 días y los pisa en cada corrida. Este paso guarda aparte, en el repo
// PRIVADO bynina-datos, un archivo por mes: historial/AAAA-MM.json. Nunca borra meses.
//   - Primera vez (no existe historial/indice.json): trae todos los pedidos que entregue Tienda Nube.
//   - Después: rehace el mes en curso y los 3 anteriores (por pagos y cancelaciones tardías).
//   - Si un mes vuelve con mucho menos que lo guardado, NO lo pisa y avisa.
// Formato: variantes[idVariante] = { p: idProducto, k: código (SKU), n: nombre, c: color, t: talle }
//          ventas = [día, idVariante, unidades, facturación]  (precio × cantidad, igual que el Dashboard)
// Solo ventas pagadas y no canceladas. Sin datos de clientas.

const crypto = require("crypto");

const REPO = process.env.DATOS_REPO || "arielharari28-cloud/bynina-datos";
const TOKEN = process.env.DATOS_TOKEN;
const TN_BASE = `https://api.tiendanube.com/2025-03/${process.env.TN_STORE_ID}`;
const MESES_A_REHACER = 4; // el actual + 3
const MESES_VACIOS_CORTE = 24; // carga inicial: corta después de dos años seguidos sin pedidos
const MES_PISO = "2012-01";
const ARG_MS = 3 * 3600 * 1000;

const esperar = (ms) => new Promise((r) => setTimeout(r, ms));
const fechaAR = (d) => new Date(new Date(d).getTime() - ARG_MS).toISOString().slice(0, 10);
const mesMas = (mes, n) => {
  const [y, m] = mes.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7);
};
const inicioMes = (mes) => new Date(Date.parse(`${mes}-01T00:00:00Z`) + ARG_MS);

// ---------- Tienda Nube ----------
async function tnPagina(params) {
  const url = new URL(`${TN_BASE}/orders`);
  Object.entries(params).forEach(([k, v]) => url.searchParams.set(k, v));
  for (let intento = 1; ; intento++) {
    let r, cuerpo;
    try {
      r = await fetch(url.toString(), {
        headers: {
          Authentication: `bearer ${process.env.TN_ACCESS_TOKEN}`,
          "User-Agent": "ByNINA Dashboard (dashboard@bynina.com.ar)",
        },
        signal: AbortSignal.timeout(40000),
      });
      cuerpo = await r.text();
    } catch (e) {
      if (intento >= 4) throw e;
      await esperar(intento * 3000);
      continue;
    }
    if (r.ok) return JSON.parse(cuerpo);
    // Tienda Nube contesta 404 "Last page is N" cuando no hay más pedidos en el rango.
    if (r.status === 404 && /last page/i.test(cuerpo)) return [];
    if ((r.status === 429 || r.status >= 500) && intento < 4) { await esperar(intento * 3000); continue; }
    throw new Error(`Tienda Nube ${r.status}: ${cuerpo.slice(0, 300)}`);
  }
}

async function pedidosDelMes(mes) {
  const porPagina = 200;
  const todos = new Map();
  for (let page = 1; ; page++) {
    const lote = await tnPagina({
      created_at_min: inicioMes(mes).toISOString(),
      created_at_max: new Date(inicioMes(mesMas(mes, 1)).getTime() - 1000).toISOString(),
      fields: "id,created_at,status,payment_status,products",
      per_page: porPagina,
      page,
    });
    if (!Array.isArray(lote)) throw new Error("Tienda Nube: respuesta inesperada");
    lote.forEach((o) => todos.set(o.id, o));
    if (lote.length < porPagina) break;
    await esperar(300);
  }
  // Por si la API no respeta el rango, se queda solo con los del mes en hora argentina.
  return [...todos.values()].filter((o) => fechaAR(o.created_at).slice(0, 7) === mes);
}

// ---------- Armado ----------
const texto = (v) => (v && typeof v === "object" ? v.es || Object.values(v)[0] : v) || null;
const vendido = (o) => o.status !== "cancelled" && ["paid", "authorized"].includes(o.payment_status);

function armarMes(mes, pedidos) {
  const variantes = {}, filas = new Map();
  const pagos = pedidos.filter(vendido).sort((a, b) => new Date(a.created_at) - new Date(b.created_at) || a.id - b.id);
  let u = 0, f = 0;
  pagos.forEach((o) => {
    const dia = fechaAR(o.created_at);
    (o.products || []).forEach((li) => {
      const vals = (li.variant_values || []).map(texto);
      const id = String(li.variant_id || `p${li.product_id}|${vals.join("|")}`);
      const cant = Number(li.quantity || 0), plata = Number(li.price || 0) * cant;
      variantes[id] = { p: li.product_id || null, k: li.sku || null, n: texto(li.name), c: vals[0] || null, t: vals[1] || null };
      const clave = `${dia}~${id}`;
      const fila = filas.get(clave) || [dia, id, 0, 0];
      fila[2] += cant; fila[3] += plata;
      filas.set(clave, fila);
      u += cant; f += plata;
    });
  });
  const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  const ventas = [...filas.values()].sort((a, b) => cmp(a[0], b[0]) || cmp(a[1], b[1]));
  ventas.forEach((x) => { x[3] = Math.round(x[3]); });
  const totales = { pedidos: pagos.length, u, f: Math.round(f) };
  const contenido =
    `{"mes":"${mes}","totales":${JSON.stringify(totales)},\n"variantes":{\n` +
    Object.keys(variantes).sort().map((k) => `${JSON.stringify(k)}:${JSON.stringify(variantes[k])}`).join(",\n") +
    `\n},\n"ventas":[\n` + ventas.map((x) => JSON.stringify(x)).join(",\n") + `\n]}\n`;
  return { totales, contenido };
}

// ---------- GitHub (repo privado) ----------
async function gh(path, opts = {}) {
  const r = await fetch(`https://api.github.com/repos/${REPO}/contents/${path}`, {
    ...opts,
    headers: { Authorization: `Bearer ${TOKEN}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" },
  });
  if (r.status === 404 && !opts.method) return null;
  if (!r.ok) throw new Error(`GitHub ${r.status}: ${await r.text()}`);
  return r.json();
}
async function subir(nombre, contenido) {
  const actual = await gh(nombre);
  const buf = Buffer.from(contenido, "utf8");
  // Se compara por hash: GitHub no devuelve el contenido de archivos de más de 1 MB.
  const sha = crypto.createHash("sha1").update(`blob ${buf.length}\0`).update(buf).digest("hex");
  if (actual && actual.sha === sha) return "sin cambios";
  await gh(nombre, {
    method: "PUT",
    body: JSON.stringify({ message: `Actualiza ${nombre}`, content: buf.toString("base64"), ...(actual ? { sha: actual.sha } : {}) }),
  });
  return "subido";
}

async function main() {
  if (!TOKEN) throw new Error("Falta DATOS_TOKEN");
  const previo = await gh("historial/indice.json");
  const indice = previo ? JSON.parse(Buffer.from(previo.content, "base64").toString("utf8")) : { meses: {} };
  const inicial = !previo;
  const mesActual = fechaAR(new Date()).slice(0, 7);
  let vacios = 0;

  for (let i = 0; inicial || i < MESES_A_REHACER; i++) {
    const mes = mesMas(mesActual, -i);
    if (mes < MES_PISO) break;
    const pedidos = await pedidosDelMes(mes);
    if (!pedidos.length) {
      console.log(`${mes}: sin pedidos`);
      if (inicial && ++vacios >= MESES_VACIOS_CORTE) break;
      continue;
    }
    vacios = 0;
    const { totales, contenido } = armarMes(mes, pedidos);
    const antes = indice.meses[mes];
    if (antes && antes.u >= 50 && totales.u < antes.u * 0.8) {
      console.log(`::warning::Historial ${mes}: vino con ${totales.u} u y había ${antes.u}. No se pisa.`);
      continue;
    }
    console.log(`${mes}: ${totales.pedidos} pedidos · ${totales.u} u · ${await subir(`historial/${mes}.json`, contenido)}`);
    indice.meses[mes] = totales;
  }

  const ordenado = {};
  Object.keys(indice.meses).sort().forEach((m) => { ordenado[m] = indice.meses[m]; });
  console.log(`indice: ${await subir("historial/indice.json", JSON.stringify({ meses: ordenado }, null, 1) + "\n")}`);
}

if (require.main === module) main().catch((e) => { console.error(e); process.exit(1); });
module.exports = { main, armarMes, mesMas };
