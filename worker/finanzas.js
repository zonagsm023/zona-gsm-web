// Finanzas del dueño: página cuentas.zonagsm.site/cuentas y bot de Telegram aparte (no es el de avisos).
//
// Seguridad: además de la clave del admin, pide un código de Google Authenticator. El secreto del código y el token del bot
// se guardan cifrados con una llave que sale de ADMIN_TOKEN: si se cambia esa clave hay que volver a activar el código
// (con el código de recuperación que se muestra una sola vez).
//
// Cada persona tiene lo suyo: el dueño (claves sin prefijo, movimientos con persona 'dueno') y cada socio inversionista
// (claves «s<id>:…», persona 's<id>'). Un socio entra con su pase de zonagsmserver.com (ya pasó su Authenticator allá) y
// nunca ve lo del dueño ni lo de otro socio. Ver comoPersona().
//
// Libro: fin_movs (gastos, ingresos, traslados). El saldo de cada cuenta = lo último que anotó el dueño en el cuadre
// (cuentas_saldos) + lo que se movió después. Nada mueve dinero de verdad: solo se anota y se sugiere.
//
// El "robot" entiende textos como «gasolina 40 mil nequi» con reglas fijas (interpretar) y propone cómo repartir la plata
// que entra (repartir). La IA (finanzas-ia.js) revisa lo del robot, contesta preguntas, lee fotos de recibos y escucha
// notas de voz. Si la IA no responde, queda lo del robot.

import { pedirIA, probarIA, ultimoModelo, leerJson as leerJsonIA, sistemaRevisar, sistemaAsesor } from "./finanzas-ia.js";

const enc = new TextEncoder();
const hex = (b) => Array.from(new Uint8Array(b), (x) => x.toString(16).padStart(2, "0")).join("");
const b64 = (b) => { const u = new Uint8Array(b); let s = ""; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000)); return btoa(s); };
const TG_API = "https://api.telegram.org";
const de64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const sha = async (s) => hex(await crypto.subtle.digest("SHA-256", enc.encode(s)));
const azar = (n) => hex(crypto.getRandomValues(new Uint8Array(n)));
const str = (v) => String(v == null ? "" : v).trim();
function iguales(a, b) {
  a = String(a); b = String(b);
  if (a.length !== b.length) return false;
  let x = 0;
  for (let i = 0; i < a.length; i++) x |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return x === 0;
}

export const CUENTAS = { BOLD: "Bold", NEQUI: "Nequi", BANCOLOMBIA: "Bancolombia", EFECTIVO: "Efectivo", BINANCE: "Binance", AHORRO: "Ahorro" };
const EN_USD = (c) => c === "BINANCE";
export const CATEGORIAS = {
  GASTO: { PERSONAL: ["Comida", "Transporte", "Arriendo", "Internet", "Servicios", "Salud", "Ropa", "Familia", "Diversión", "Deuda", "Otros"],
           NEGOCIO: ["Recarga de panel", "Renta de tool", "Repuestos", "Publicidad", "Otros del negocio"] },
  INGRESO: { PERSONAL: ["Ingreso extra", "Préstamo recibido", "Otros"], NEGOCIO: ["Servicio remoto", "Servicio en local", "Venta", "Retiro del negocio", "Otros del negocio"] },
  TRASLADO: { PERSONAL: ["Ahorro", "Entre cuentas"], NEGOCIO: ["Entre cuentas"] },
};
const SESION_MS = 8 * 3600000;
const hoyCo = () => new Date(Date.now() - 5 * 3600000).toISOString().slice(0, 10);

// ---------------------------------------------------------------- base de datos
let listo = false;
async function preparar(env) {
  if (listo) return;
  try { await env.DB.prepare("ALTER TABLE fin_movs ADD COLUMN persona TEXT NOT NULL DEFAULT 'dueno'").run(); } catch (_) { /* ya existe o la tabla nace abajo */ }
  await env.DB.batch([
    env.DB.prepare("CREATE TABLE IF NOT EXISTS fin_config (k TEXT PRIMARY KEY, v TEXT NOT NULL)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS fin_sesiones (hash TEXT PRIMARY KEY, vence INTEGER NOT NULL)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS fin_movs (id TEXT PRIMARY KEY, fecha TEXT NOT NULL, tipo TEXT NOT NULL, ambito TEXT NOT NULL, categoria TEXT NOT NULL, cuenta TEXT NOT NULL, destino TEXT, monto REAL NOT NULL, nota TEXT, origen TEXT NOT NULL, creado TEXT NOT NULL, anulado INTEGER NOT NULL DEFAULT 0, persona TEXT NOT NULL DEFAULT 'dueno')"),
    env.DB.prepare("CREATE INDEX IF NOT EXISTS fin_movs_fecha ON fin_movs (fecha)"),
    env.DB.prepare("CREATE INDEX IF NOT EXISTS fin_movs_persona ON fin_movs (persona, fecha)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS cuentas_saldos (cuenta TEXT PRIMARY KEY, monto REAL NOT NULL, t TEXT NOT NULL)"),
  ]);
  try { await env.DB.prepare("ALTER TABLE fin_movs ADD COLUMN persona TEXT NOT NULL DEFAULT 'dueno'").run(); } catch (_) { /* ya existe */ }
  await prepararExcel(env);
  listo = true;
}

// ---------------------------------------------------------------- Excel (cuentas-excel) <-> Cuentas
// Lo cobrado en el Excel (cuentas_movimientos PAGADO) suma a la cuenta donde entró (columna «cobro en») y los gastos/ingresos
// anotados en la hoja «Gastos personales» del Excel restan o suman. Cuenta solo lo que pasó después del último cuadre de esa
// cuenta, igual que fin_movs. pagado_en lo pone la base sola (trigger), venga el cambio de donde venga.
let excelListo = false;
export async function prepararExcel(env) {
  if (excelListo) return;
  try { await env.DB.prepare("ALTER TABLE cuentas_movimientos ADD COLUMN pagado_en TEXT").run(); } catch (_) { /* ya existe o no hay tabla aún */ }
  try {
    await env.DB.batch([
      env.DB.prepare("CREATE TRIGGER IF NOT EXISTS cm_pagado_ins AFTER INSERT ON cuentas_movimientos WHEN NEW.pagado = 'PAGADO' AND NEW.pagado_en IS NULL BEGIN UPDATE cuentas_movimientos SET pagado_en = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE rowid = NEW.rowid; END"),
      env.DB.prepare("CREATE TRIGGER IF NOT EXISTS cm_pagado_upd AFTER UPDATE OF pagado ON cuentas_movimientos WHEN NEW.pagado IS NOT OLD.pagado BEGIN UPDATE cuentas_movimientos SET pagado_en = CASE WHEN NEW.pagado = 'PAGADO' THEN strftime('%Y-%m-%dT%H:%M:%fZ', 'now') END WHERE rowid = NEW.rowid; END"),
    ]);
    excelListo = true;
  } catch (_) { /* la tabla del Excel nace con la primera visita a la hoja */ }
}
const CTA_EXCEL = (m) => { const k = sinT(m || "Nequi").toUpperCase(); return k.startsWith("BOLD") ? "BOLD" : k.startsWith("NEQ") ? "NEQUI" : k.startsWith("BANCO") ? "BANCOLOMBIA" : k.startsWith("EFEC") ? "EFECTIVO" : k.startsWith("BIN") ? "BINANCE" : ""; };
// Movimientos del Excel con la forma de fin_movs (origen EXCEL). Solo los del dueño: el Excel es del negocio.
// Bold cobra comisión: a la cuenta Bold entra lo cobrado menos su % y su valor fijo (los pone el dueño en Cuentas).
export async function boldCfg(env) { const b = await leerJson({ DB: env.DB }, "bold", {}); return { pct: Math.min(20, Math.max(0, num(b.pct) || 0)), fijo: Math.max(0, Math.round(num(b.fijo)) || 0) }; }
const netoBold = (monto, b) => Math.max(0, Math.round(monto - monto * b.pct / 100 - b.fijo));
const fechaBog = (iso) => { const t = Date.parse(iso); return isNaN(t) ? "" : new Date(t - 5 * 3600000).toISOString().slice(0, 10); };
export async function movsExcel(env, desde = "2000-01-01") {
  if (!esDueno(env)) return [];
  await prepararExcel(env);
  const r = [], bold = await boldCfg(env);
  // Recargas de zonagsmserver.com pagadas con Bold: esa plata llega a la cuenta Bold.
  try {
    const sv = await env.DB.prepare("SELECT v FROM auto_config WHERE k = 'server_pedidos'").first();
    for (const x of (sv ? JSON.parse(sv.v).recargas || [] : [])) {
      const f = fechaBog(x.fecha), monto = netoBold(Number(x.cop) || 0, bold);
      if (str(x.metodo).toUpperCase() !== "BOLD" || !monto || f < desde) continue;
      r.push({ id: "SV-" + x.nro, fecha: f, tipo: "INGRESO", ambito: "NEGOCIO", categoria: "Recarga Server", cuenta: "BOLD", destino: null, monto,
        nota: (str(x.cliente) + " · " + str(x.nro)).slice(0, 120), origen: "SERVER", creado: new Date(Date.parse(x.fecha)).toISOString() });
    }
  } catch (_) { /* sin datos del Server */ }
  try {
    const cob = (await env.DB.prepare("SELECT id, fecha, cliente, operador, detalle, origen, venta, moneda, usdt, metodo, pagado_en FROM cuentas_movimientos WHERE pagado = 'PAGADO' AND estado <> 'RECHAZADO' AND venta > 0 AND pagado_en IS NOT NULL AND COALESCE(lote, '') = '' AND fecha >= ?").bind(desde).all()).results || [];
    for (const m of cob) {
      const cuenta = CTA_EXCEL(m.metodo); if (!cuenta) continue;
      const bruto = cuenta === "BINANCE" ? (m.moneda === "USDT" ? Number(m.usdt) || 0 : 0) : Number(m.venta) || 0, monto = cuenta === "BOLD" ? netoBold(bruto, bold) : bruto; if (!monto) continue;
      r.push({ id: "XL-" + m.id, fecha: m.fecha, tipo: "INGRESO", ambito: "NEGOCIO", categoria: "Cobro " + (m.origen === "NO REGISTRO" ? "No Registro" : m.origen === "E-SIM" ? "eSIM" : m.origen === "RENTA" ? "Renta" : "Servicio"),
        cuenta, destino: null, monto, nota: [m.cliente, m.operador || m.detalle].filter(Boolean).join(" · ").slice(0, 120), origen: "EXCEL", creado: m.pagado_en });
    }
  } catch (_) { /* sin tabla del Excel */ }
  try {
    const gas = (await env.DB.prepare("SELECT id, fecha, datos, creado_en FROM cuentas_registros WHERE hoja = 'gasto' AND COALESCE(lote, '') = '' AND fecha >= ?").bind(desde).all()).results || [];
    for (const g of gas) {
      let d = {}; try { d = JSON.parse(g.datos); } catch (_) { continue; }
      const cuenta = CTA_EXCEL(d.metodo), monto = Number(d.monto) || 0; if (!cuenta || !monto || cuenta === "BINANCE") continue;
      const creado = String(g.creado_en || "").includes("T") ? g.creado_en : String(g.creado_en || "").replace(" ", "T") + "Z";
      r.push({ id: "XG-" + g.id, fecha: g.fecha || hoyCo(), tipo: d.tipo === "INGRESO" ? "INGRESO" : "GASTO", ambito: "PERSONAL", categoria: str(d.cat) || (d.tipo === "INGRESO" ? "Ingreso" : "Gasto"),
        cuenta, destino: null, monto, nota: str(d.concepto).slice(0, 120), origen: "EXCEL", creado });
    }
  } catch (_) { /* sin tabla del Excel */ }
  return r;
}
// ---------------------------------------------------------------- reparto de ganancia entre socios
// Ganancia a repartir del mes = lo vendido en las dos webs − su costo − gastos del negocio. El dueño pone el % de cada socio;
// lo que sobra es del dueño. Los pagos a un socio son gastos «Reparto socio» con «[sN] AAAA-MM» en la nota (no cuentan como gasto).
const G_INGRESO = ["Servicio remoto", "Servicio en local", "Venta", "Otros del negocio"];
const G_GASTO_FUERA = ["Recarga de panel", "Reparto socio"]; // recargar un panel no es gasto: el costo ya va en cada servicio
async function sociosLista(env) {
  try { return ((await env.DB.prepare("SELECT socio_id, usuario FROM socios_pases p WHERE vence = (SELECT MAX(vence) FROM socios_pases q WHERE q.socio_id = p.socio_id) GROUP BY socio_id ORDER BY socio_id").all()).results || [])
    .map((r) => ({ id: "s" + Number(r.socio_id), nombre: str(r.usuario).slice(0, 40) || "Socio " + r.socio_id })); } catch (_) { return []; }
}
export async function ganancias(env, mes) {
  mes = /^\d{4}-\d{2}$/.test(str(mes)) ? str(mes) : hoyCo().slice(0, 7);
  const base = { DB: env.DB }, q = async (sql, ...b) => { try { return (await env.DB.prepare(sql).bind(...b).all()).results || []; } catch (_) { return []; } };
  const web = (await q("SELECT COUNT(*) n, COALESCE(SUM(venta), 0) venta, COALESCE(SUM(costo), 0) costo FROM cuentas_movimientos WHERE fecha LIKE ? AND estado <> 'RECHAZADO'", mes + "%"))[0] || { n: 0, venta: 0, costo: 0 };
  let sv = { n: 0, venta: 0, costo: 0, tasa: 0 };
  try {
    const r = await env.DB.prepare("SELECT v FROM auto_config WHERE k = 'server_pedidos'").first(), d = r ? JSON.parse(r.v) : null;
    if (d) { const l = (d.pedidos || []).filter((x) => fechaBog(x.fecha).startsWith(mes) && x.estado !== "RECHAZADO"), t = Number(d.tasa) || 0;
      sv = { n: l.length, venta: Math.round(l.reduce((a, x) => a + (Number(x.venta) || 0), 0) * t), costo: Math.round(l.reduce((a, x) => a + (Number(x.costo) || 0), 0) * t), tasa: t }; }
  } catch (_) { /* sin datos del Server */ }
  const fm = await q("SELECT tipo, categoria, cuenta, monto, nota FROM fin_movs WHERE persona = 'dueno' AND anulado = 0 AND ambito = 'NEGOCIO' AND fecha LIKE ? AND cuenta <> 'BINANCE'", mes + "%");
  const otros = fm.filter((m) => m.tipo === "INGRESO" && G_INGRESO.includes(m.categoria)).reduce((a, m) => a + Number(m.monto), 0);
  const gastos = fm.filter((m) => m.tipo === "GASTO" && !G_GASTO_FUERA.includes(m.categoria)).reduce((a, m) => a + Number(m.monto), 0);
  const ventas = Math.round(Number(web.venta) + sv.venta + otros), costos = Math.round(Number(web.costo) + sv.costo);
  const ganancia = ventas - costos - Math.round(gastos), aRepartir = Math.max(0, ganancia);
  const pct = await leerJson(base, "socios_pct", {}), pagos = {};
  for (const m of await q("SELECT nota, monto FROM fin_movs WHERE persona = 'dueno' AND anulado = 0 AND categoria = 'Reparto socio' AND nota LIKE ?", "%] " + mes + "%")) {
    const k = (/^\[(s\d+)\]/.exec(str(m.nota)) || [])[1]; if (k) pagos[k] = (pagos[k] || 0) + Number(m.monto);
  }
  const lista = await sociosLista(env);
  for (const k of Object.keys(pct)) if (!lista.some((x) => x.id === k)) lista.push({ id: k, nombre: "Socio " + k.slice(1) });
  const socios = lista.map((x) => { const p = Math.min(100, Math.max(0, Number(pct[x.id]) || 0)), toca = Math.round(aRepartir * p / 100), pagado = Math.round(pagos[x.id] || 0);
    return { ...x, pct: p, toca, pagado, falta: Math.max(0, toca - pagado) }; });
  const pctSocios = socios.reduce((a, x) => a + x.pct, 0);
  return { mes, web: { n: web.n, venta: Math.round(web.venta), costo: Math.round(web.costo) }, server: sv, otros: Math.round(otros), gastos: Math.round(gastos),
    ventas, costos, ganancia, socios, dueno: { pct: Math.max(0, 100 - pctSocios), toca: Math.round(aRepartir * Math.max(0, 100 - pctSocios) / 100) } };
}

// La persona viaja en el mismo env (una copia con __per y __pre): así cada función guarda y lee solo lo de esa persona.
export function comoPersona(env, socio) {
  if (!socio) return env;
  const e = Object.create(env);
  e.__per = "s" + Number(socio.socio_id); e.__pre = e.__per + ":"; e.__nombre = str(socio.usuario).slice(0, 40) || "Socio";
  return e;
}
const per = (env) => env.__per || "dueno";
const esDueno = (env) => !env.__per;
const leer = async (env, k) => { const r = await env.DB.prepare("SELECT v FROM fin_config WHERE k = ?").bind((env.__pre || "") + k).first(); return r ? r.v : null; };
const leerJson = async (env, k, def) => { try { const v = await leer(env, k); return v ? JSON.parse(v) : def; } catch (_) { return def; } };
const poner = (env, k, v) => env.DB.prepare("INSERT OR REPLACE INTO fin_config (k, v) VALUES (?, ?)").bind((env.__pre || "") + k, typeof v === "string" ? v : JSON.stringify(v)).run();
const quitar = (env, ...ks) => env.DB.batch(ks.map((k) => env.DB.prepare("DELETE FROM fin_config WHERE k = ?").bind((env.__pre || "") + k)));

// ---------------------------------------------------------------- cifrado y código de 6 números
async function llave(env) {
  const m = str(env.ADMIN_TOKEN);
  if (m.length < 8) throw new Error("Falta ADMIN_TOKEN");
  return crypto.subtle.importKey("raw", await crypto.subtle.digest("SHA-256", enc.encode("finanzas:" + m)), "AES-GCM", false, ["encrypt", "decrypt"]);
}
async function cifrar(env, texto) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  return b64(iv) + "." + b64(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await llave(env), enc.encode(texto)));
}
async function descifrar(env, dato) {
  if (!dato) return "";
  try {
    const [iv, c] = String(dato).split(".");
    return new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: de64(iv) }, await llave(env), de64(c)));
  } catch (_) { return ""; } // la clave del admin cambió
}
const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
export const nuevoSecreto = () => Array.from(crypto.getRandomValues(new Uint8Array(32)), (x) => B32[x & 31]).join("");
export async function codigoTotp(secreto, paso) {
  let bits = "";
  for (const c of secreto) bits += B32.indexOf(c).toString(2).padStart(5, "0");
  const k = await crypto.subtle.importKey("raw", Uint8Array.from(bits.match(/.{8}/g), (x) => parseInt(x, 2)), { name: "HMAC", hash: "SHA-1" }, false, ["sign"]);
  const m = new DataView(new ArrayBuffer(8));
  m.setUint32(4, paso);
  const h = new Uint8Array(await crypto.subtle.sign("HMAC", k, m.buffer)), o = h[19] & 15;
  return String((((h[o] & 127) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3]) % 1000000).padStart(6, "0");
}
async function pasoTotp(secreto, codigo) {
  codigo = str(codigo).replace(/\s/g, "");
  if (!secreto || !/^\d{6}$/.test(codigo)) return 0;
  const ahora = Math.floor(Date.now() / 30000);
  for (const p of [ahora, ahora - 1, ahora + 1]) if (iguales(await codigoTotp(secreto, p), codigo)) return p;
  return 0;
}

// ¿El código de Authenticator ya está activo?
export async function finActivo(env) { await preparar(env); return !!(await leer(env, "totp")); }
async function sesionValida(env, request) {
  const t = str(request.headers.get("X-Fin"));
  if (!/^[0-9a-f]{64}$/.test(t)) return false;
  return !!(await env.DB.prepare("SELECT 1 FROM fin_sesiones WHERE hash = ? AND vence > ?").bind(await sha(t), Date.now()).first());
}
// Para las acciones viejas de cuentas (get_cuentas2, cuadre, gastos): con el código activo, piden también la sesión.
export async function finPermitido(env, request) { return !(await finActivo(env)) || await sesionValida(env, request); }
async function nuevaSesion(env) {
  const t = azar(32);
  await env.DB.batch([
    env.DB.prepare("DELETE FROM fin_sesiones WHERE vence < ?").bind(Date.now()),
    env.DB.prepare("INSERT INTO fin_sesiones (hash, vence) VALUES (?, ?)").bind(await sha(t), Date.now() + SESION_MS),
  ]);
  return t;
}

// ---------------------------------------------------------------- montos y textos
const num = (v) => { const n = Number(String(v == null ? "" : v).replace(/[^\d.,-]/g, "").replace(/\.(?=\d{3}(\D|$))/g, "").replace(",", ".")); return Number.isFinite(n) ? n : NaN; };
export const fmtMonto = (n, cuenta) => EN_USD(cuenta) ? "US$ " + (Math.round(n * 100) / 100).toLocaleString("es-CO", { maximumFractionDigits: 2 }) : "$ " + Math.round(n).toLocaleString("es-CO");
const sinT = (s) => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
const limpio = (v, n = 120) => str(v).replace(/[<>"`\\]/g, "").slice(0, n);

// ---------------------------------------------------------------- robot: entender un texto
// Devuelve { movs: [...], dudas: [...] }. Cada mov: { tipo, ambito, categoria, cuenta, destino, monto, nota, fecha }.
// En Colombia «almuerzo 15» son 15.000 y «cuota del carro 850» son 850.000: un número menor a 1.000 sin «usd» se lee en miles.
const PAL = {
  ingreso: /\b(me pagaron|pagaron|me pago|cobre|cobro|entro|entraron|recibi|me llego|llegaron|vendi|ingreso|gane|me consignaron|me transfirieron|abonaron)\b/,
  ahorro: /\b(ahorre|ahorro|guarde|aparte para ahorr)/,
  traslado: /\b(pase|pasé|transferi|movi|mande de|saque de .* a|retire de)\b/,
  negocio: /\b(remoto|servicio|libere|liberacion|unlock|desbloque|frp|flasheo|flash|panel|heart|punto digital|recargue|recarga de|renta|tool|cliente|imei|cuenta google|icloud|samsung|xiaomi|motorola|moto g|tecno|infinix|iphone|reparacion|repuesto|pantalla|publicidad|anuncio)\b/,
};
const CAT_REGLAS = [
  [/\b(almuerzo|desayuno|comida|cena|mercado|restaurante|domicilio|rappi|empanada|cafe|gaseosa|pan|fruta|carne|pollo)\b/, "Comida"],
  [/\b(gasolina|tanqueo|taxi|uber|didi|bus|mio|pasaje|parqueadero|peaje|moto|lavada)\b/, "Transporte"],
  [/\b(arriendo|alquiler)\b/, "Arriendo"],
  [/\b(internet|wifi|claro hogar|plan de datos|recarga celular)\b/, "Internet"],
  [/\b(luz|agua|gas|servicios publicos|emcali|energia|acueducto)\b/, "Servicios"],
  [/\b(drogueria|medico|medicina|cita|salud|eps|odontologo)\b/, "Salud"],
  [/\b(ropa|zapatos|tenis|camisa|pantalon)\b/, "Ropa"],
  [/\b(mama|papa|hijo|hija|familia|esposa|novia|hermano|regalo)\b/, "Familia"],
  [/\b(cine|salida|rumba|cerveza|trago|netflix|spotify|juego|paseo)\b/, "Diversión"],
];
const CUENTA_REGLAS = [[/\bbold\b/, "BOLD"], [/\bnequi\b/, "NEQUI"], [/\b(bancolombia|banco|transferencia|consignacion)\b/, "BANCOLOMBIA"], [/\b(efectivo|cash|billete|en mano|plata en mano)\b/, "EFECTIVO"], [/\b(binance|usdt|cripto)\b/, "BINANCE"], [/\b(ahorro|alcancia)\b/, "AHORRO"]];

function montoDe(t) {
  // 1,2 millones · 1.5m · 40 mil · 40k · 850.000 · 4 usd · 15
  const m = t.match(/(\d+(?:[.,]\d+)*)\s*(millones|millon|mill|m\b|mil|k\b|lucas|barras|usd|usdt|dolares|dolar|us\$|\$)?/);
  if (!m) return null;
  let raw = m[1], u = m[2] || "", usd = /usd|dolar|us\$/.test(u) || /\b(usd|usdt|dolares|dolar)\b/.test(t.slice(m.index, m.index + m[0].length + 12));
  let n;
  if (/^\d{1,3}([.,]\d{3})+$/.test(raw)) n = Number(raw.replace(/[.,]/g, ""));
  else n = Number(raw.replace(",", "."));
  if (!Number.isFinite(n) || n <= 0) return null;
  if (/millon|mill|^m$/.test(u)) n *= 1e6;
  else if (/mil|^k$|lucas/.test(u)) n *= 1000;
  else if (/barras/.test(u)) n *= 1e6;
  else if (!usd && n < 1000) n *= 1000;
  return { monto: usd ? Math.round(n * 100) / 100 : Math.round(n), usd, fin: m.index + m[0].length, ini: m.index };
}

export function interpretar(texto, deudas = []) {
  const original = limpio(texto, 300), t0 = sinT(original);
  if (!t0) return { movs: [], dudas: ["Escribe qué pasó y cuánto, por ejemplo: gasolina 40 mil nequi."] };
  // Partes: «cobré 80 mil por nequi, la renta me costó 4 usd» = dos movimientos.
  const partes = t0.split(/\s*(?:,(?!\d)|;|\by luego\b|\by la\b|\by el\b|\. )\s*/).filter((p) => /\d/.test(p));
  const general = { negocio: PAL.negocio.test(t0), ingreso: PAL.ingreso.test(t0) };
  const movs = [], dudas = [];
  let cuentaComun = null;
  for (const [re, c] of CUENTA_REGLAS) if (re.test(t0)) { cuentaComun = c; break; }
  for (const p of partes.length ? partes : [t0]) {
    const mo = montoDe(p);
    if (!mo) continue;
    let tipo = PAL.ahorro.test(p) ? "TRASLADO" : PAL.ingreso.test(p) ? "INGRESO" : PAL.traslado.test(p) ? "TRASLADO" : "GASTO";
    if (/\b(costo|costo me|me costo|pague|gaste|compre|renta)\b/.test(p) && tipo === "INGRESO") tipo = "GASTO";
    const neg = PAL.negocio.test(p) || (general.negocio && tipo === "INGRESO");
    let ambito = neg ? "NEGOCIO" : "PERSONAL", categoria = "", cuenta = null, destino = null;
    const cuentas = CUENTA_REGLAS.filter(([re]) => re.test(p)).map(([, c]) => c);
    cuenta = cuentas[0] || null;
    if (mo.usd) cuenta = "BINANCE";
    if (tipo === "TRASLADO") {
      if (PAL.ahorro.test(p)) { categoria = "Ahorro"; ambito = "PERSONAL"; destino = "AHORRO"; if (cuenta === "AHORRO") cuenta = cuentas[1] || cuentaComun !== "AHORRO" && cuentaComun || null; }
      else { categoria = "Entre cuentas"; destino = cuentas[1] || null; if (!destino) dudas.push("¿A qué cuenta pasaste la plata?"); }
    } else if (tipo === "INGRESO") {
      categoria = ambito === "NEGOCIO" ? (/\bremoto\b/.test(t0) ? "Servicio remoto" : /\bvend/.test(p) ? "Venta" : /\b(libere|servicio|unlock|frp|flash|reparacion|pantalla)\b/.test(t0) ? "Servicio en local" : "Otros del negocio")
        : /\bprest/.test(p) ? "Préstamo recibido" : "Ingreso extra";
    } else {
      const deuda = deudas.find((d) => d.nombre && new RegExp("\\b" + sinT(d.nombre).replace(/[^a-z0-9 ]/g, "") + "\\b").test(p));
      if (deuda || /\b(cuota|deuda|prestamo|abono a|credito)\b/.test(p)) { ambito = "PERSONAL"; categoria = "Deuda" + (deuda ? ": " + deuda.nombre : ""); }
      else if (ambito === "NEGOCIO") categoria = /\b(recargue|recarga|panel|heart|punto digital)\b/.test(p) ? "Recarga de panel" : /\b(renta|tool)\b/.test(p) ? "Renta de tool" : /\b(repuesto|pantalla|bateria)\b/.test(p) ? "Repuestos" : /\b(publicidad|anuncio)\b/.test(p) ? "Publicidad" : "Otros del negocio";
      else { for (const [re, c] of CAT_REGLAS) if (re.test(p)) { categoria = c; break; } if (!categoria) categoria = "Otros"; }
    }
    if (!cuenta && cuentaComun && cuentaComun !== "AHORRO" && !(mo.usd)) cuenta = cuentaComun;
    // nota: lo que se escribió sin el monto ni la cuenta
    const nota = original.slice(0, 120);
    movs.push({ tipo, ambito, categoria, cuenta, destino, monto: mo.monto, nota, fecha: hoyCo() });
  }
  if (!movs.length) dudas.push("No encontré el valor. Escribe cuánto fue, por ejemplo: almuerzo 15 mil efectivo.");
  if (movs.some((m) => !m.cuenta)) dudas.push("¿De qué cuenta salió o a cuál entró?");
  return { movs, dudas: [...new Set(dudas)] };
}

// ---------------------------------------------------------------- validar y guardar
function validarMov(m) {
  const tipo = str(m.tipo).toUpperCase(), ambito = str(m.ambito).toUpperCase() === "NEGOCIO" ? "NEGOCIO" : "PERSONAL";
  if (!CATEGORIAS[tipo]) return "Tipo no válido.";
  const cuenta = str(m.cuenta).toUpperCase(), destino = str(m.destino).toUpperCase() || null;
  if (!CUENTAS[cuenta]) return "Elige la cuenta.";
  if (tipo === "TRASLADO" && (!CUENTAS[destino] || destino === cuenta)) return "Elige a qué cuenta pasa la plata.";
  if (tipo !== "TRASLADO" && cuenta === "AHORRO") return "El ahorro solo recibe traslados.";
  if (tipo === "TRASLADO" && EN_USD(cuenta) !== EN_USD(destino)) return "Entre Binance (dólares) y una cuenta en pesos anótalo como dos movimientos: un gasto y un ingreso.";
  const monto = EN_USD(cuenta) ? Math.round(Number(m.monto) * 100) / 100 : Math.round(Number(m.monto));
  if (!(monto > 0) || monto > 1e10) return "Escribe un valor mayor a cero.";
  let categoria = limpio(m.categoria, 60);
  if (!categoria) return "Elige la categoría.";
  const fecha = /^\d{4}-\d{2}-\d{2}$/.test(str(m.fecha)) ? str(m.fecha) : hoyCo();
  return { tipo, ambito, categoria, cuenta, destino: tipo === "TRASLADO" ? destino : null, monto, nota: limpio(m.nota, 160), fecha };
}
async function guardarMovs(env, lista, origen) {
  const ok = [];
  for (const m of lista) { const v = validarMov(m); if (typeof v === "string") throw new Error(v); ok.push(v); }
  if (!ok.length || ok.length > 10) throw new Error("No hay nada para anotar.");
  const creado = new Date().toISOString();
  const filas = ok.map((m, i) => ({ id: "FM-" + Date.now().toString(36) + "-" + azar(3) + i, ...m, origen, creado }));
  await env.DB.batch(filas.map((m) => env.DB.prepare("INSERT INTO fin_movs (id, fecha, tipo, ambito, categoria, cuenta, destino, monto, nota, origen, creado, persona) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)")
    .bind(m.id, m.fecha, m.tipo, m.ambito, m.categoria, m.cuenta, m.destino, m.monto, m.nota, m.origen, m.creado, per(env))));
  return filas;
}

// ---------------------------------------------------------------- saldos y resumen
async function saldos(env) {
  // El cuadre del dueño vive en cuentas_saldos (lo usan también las acciones viejas); el de un socio, en su fin_config «cuadre».
  const base = esDueno(env) ? Object.fromEntries(((await env.DB.prepare("SELECT cuenta, monto, t FROM cuentas_saldos").all()).results || []).map((x) => [x.cuenta, x])) : await leerJson(env, "cuadre", {});
  const movs = ((await env.DB.prepare("SELECT cuenta, destino, tipo, monto, creado FROM fin_movs WHERE anulado = 0 AND persona = ?").bind(per(env)).all()).results || []).concat(await movsExcel(env));
  const r = {};
  for (const c of Object.keys(CUENTAS)) r[c] = { monto: base[c] ? Number(base[c].monto) : 0, cuadre: base[c] ? base[c].t : null };
  for (const m of movs) {
    const desde = (c) => !r[c].cuadre || m.creado > r[c].cuadre;
    if (m.tipo === "INGRESO" && desde(m.cuenta)) r[m.cuenta].monto += m.monto;
    if (m.tipo !== "INGRESO" && desde(m.cuenta)) r[m.cuenta].monto -= m.monto;
    if (m.tipo === "TRASLADO" && m.destino && r[m.destino] && desde(m.destino)) r[m.destino].monto += m.monto;
  }
  for (const c of Object.keys(r)) r[c].monto = EN_USD(c) ? Math.round(r[c].monto * 100) / 100 : Math.round(r[c].monto);
  return r;
}
const CONFIG_DEF = { fijos: [], deudas: [], ahorro: { meta: 0, fecha: "", inicial: 0 } };
async function config(env) { const c = await leerJson(env, "config", CONFIG_DEF); return { ...CONFIG_DEF, ...c, ahorro: { ...CONFIG_DEF.ahorro, ...(c.ahorro || {}) } }; }
function mesesHasta(fecha) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha || "")) return 0;
  const [a, m] = hoyCo().split("-").map(Number), [b, n] = fecha.split("-").map(Number);
  return Math.max(1, (b - a) * 12 + (n - m) + 1);
}
// Cuánto falta este mes en fijos, cuotas y ahorro, y el progreso general.
async function estadoMes(env, cfg, sal, mesPedido) {
  const mes = mesPedido || hoyCo().slice(0, 7), dia = mesPedido ? 40 : Number(hoyCo().slice(8));
  const movs = (await env.DB.prepare("SELECT * FROM fin_movs WHERE anulado = 0 AND persona = ? AND fecha LIKE ? ORDER BY fecha DESC, creado DESC").bind(per(env), mes + "%").all()).results || [];
  const gastoCat = (re) => movs.filter((m) => m.tipo === "GASTO" && re.test(sinT(m.categoria + " " + m.nota))).reduce((n, m) => n + (EN_USD(m.cuenta) ? 0 : m.monto), 0);
  const fijos = cfg.fijos.map((f) => { const pagado = Math.min(f.monto, gastoCat(new RegExp("\\b" + sinT(f.nombre).replace(/[^a-z0-9 ]/g, "") + "\\b")));
    return { ...f, pagado, falta: Math.max(0, f.monto - pagado), dias: f.dia ? f.dia - dia : null }; });
  const deudas = cfg.deudas.map((d) => { const pagado = movs.filter((m) => m.tipo === "GASTO" && m.categoria === "Deuda: " + d.nombre).reduce((n, m) => n + m.monto, 0);
    const total_pagado = 0; return { ...d, pagado_mes: pagado, falta_mes: Math.max(0, (d.cuota || 0) - pagado), dias: d.dia ? d.dia - dia : null, total_pagado }; });
  // Lo que ya se pagó de cada deuda desde que se anotó (para mostrar cuánto queda).
  for (const d of deudas) {
    const r = await env.DB.prepare("SELECT COALESCE(SUM(monto), 0) AS n FROM fin_movs WHERE anulado = 0 AND persona = ? AND tipo = 'GASTO' AND categoria = ? AND fecha >= ?").bind(per(env), "Deuda: " + d.nombre, d.desde || "2000-01-01").first();
    d.total_pagado = r ? r.n : 0; d.queda = Math.max(0, (d.total || 0) - d.total_pagado);
  }
  const ahorrado = (cfg.ahorro.inicial || 0) + (sal.AHORRO ? sal.AHORRO.monto : 0);
  const ahorroMes = movs.filter((m) => m.tipo === "TRASLADO" && m.destino === "AHORRO").reduce((n, m) => n + m.monto, 0) - movs.filter((m) => m.tipo === "TRASLADO" && m.cuenta === "AHORRO").reduce((n, m) => n + m.monto, 0);
  const meses = mesesHasta(cfg.ahorro.fecha), faltaMeta = Math.max(0, (cfg.ahorro.meta || 0) - ahorrado);
  const cuotaAhorro = meses ? Math.ceil((faltaMeta + ahorroMes) / meses / 1000) * 1000 : 0;
  const personal = movs.filter((m) => m.ambito === "PERSONAL" && !EN_USD(m.cuenta));
  const negocio = movs.filter((m) => m.ambito === "NEGOCIO");
  const suma = (l, tipo) => l.filter((m) => m.tipo === tipo).reduce((n, m) => n + m.monto, 0);
  const porCat = {};
  for (const m of personal.filter((m) => m.tipo === "GASTO")) porCat[m.categoria.split(":")[0]] = (porCat[m.categoria.split(":")[0]] || 0) + m.monto;
  return {
    mes, movs, fijos, deudas, por_categoria: porCat,
    gasto_personal: suma(personal, "GASTO"), ingreso_personal: suma(personal, "INGRESO"),
    ingreso_negocio: suma(negocio.filter((m) => !EN_USD(m.cuenta)), "INGRESO"), gasto_negocio: suma(negocio.filter((m) => !EN_USD(m.cuenta)), "GASTO"),
    ahorro: { meta: cfg.ahorro.meta || 0, fecha: cfg.ahorro.fecha || "", ahorrado, mes: ahorroMes, cuota_mes: cuotaAhorro, falta_mes: Math.max(0, cuotaAhorro - ahorroMes), meses, pct: cfg.ahorro.meta ? Math.min(100, Math.round(ahorrado * 100 / cfg.ahorro.meta)) : 0 },
    fijos_falta: fijos.reduce((n, f) => n + f.falta, 0), cuotas_falta: deudas.reduce((n, d) => n + d.falta_mes, 0), deuda_total: deudas.reduce((n, d) => n + d.queda, 0),
  };
}

// ---------------------------------------------------------------- robot: repartir lo que entra
// Orden: lo que vence pronto, la reposición de los paneles (si entra plata del negocio), cuotas, demás fijos y ahorro.
// Siempre deja al menos el 10 % libre. Redondea a mil. Es una sugerencia: nada se mueve solo.
export function repartir(monto, est, caja, negocio) {
  monto = Math.round(Number(monto) || 0);
  if (!(monto > 0)) return { monto: 0, lineas: [] };
  let queda = Math.floor(monto * 0.9 / 1000) * 1000;
  const lineas = [], toma = (clave, nombre, necesita, porque) => {
    const v = Math.min(queda, Math.ceil(Math.max(0, necesita) / 1000) * 1000);
    if (v > 0) { lineas.push({ clave, nombre, monto: v, porque }); queda -= v; }
  };
  const urgentes = est.fijos.filter((f) => f.falta > 0 && f.dias != null && f.dias <= 10), demas = est.fijos.filter((f) => f.falta > 0 && !urgentes.includes(f));
  for (const f of urgentes) toma("fijo", f.nombre, f.falta, f.dias < 0 ? "ya venció" : f.dias === 0 ? "vence hoy" : "vence en " + f.dias + " días");
  if (negocio && caja && caja.tasa) for (const p of (caja.paneles || []).filter((p) => !p.credito && p.falta > 0)) toma("panel", "Recargar " + p.nombre, p.falta * caja.tasa, "tiene " + (Math.round(p.tiene * 100) / 100) + " de " + p.meta + " USD");
  if (negocio && caja && caja.tasa) for (const p of (caja.paneles || []).filter((p) => p.credito && p.debe > 0)) toma("panel", "Pagar crédito " + p.nombre, p.debe * caja.tasa, "le debes " + (Math.round(p.debe * 100) / 100) + " USD");
  for (const d of est.deudas.filter((d) => d.falta_mes > 0)) toma("deuda", "Cuota " + d.nombre, d.falta_mes, d.dias != null && d.dias <= 10 ? (d.dias < 0 ? "ya venció" : "vence en " + d.dias + " días") : "cuota del mes");
  for (const f of demas) toma("fijo", f.nombre, f.falta, f.dia ? "vence el " + f.dia : "gasto fijo");
  if (est.ahorro.falta_mes > 0) toma("ahorro", "Ahorro", est.ahorro.falta_mes, "para llegar a la meta del " + est.ahorro.fecha);
  const libre = monto - lineas.reduce((n, l) => n + l.monto, 0);
  lineas.push({ clave: "libre", nombre: "Libre para ti", monto: libre, porque: libre > monto * 0.2 ? "ya cubriste lo del mes" : "lo mínimo para el día a día" });
  return { monto, lineas };
}

// ---------------------------------------------------------------- textos cortos (Telegram y página)
const NOM_TIPO = { GASTO: "gasto", INGRESO: "ingreso", TRASLADO: "traslado" };
function lineaMov(m) {
  const signo = m.tipo === "INGRESO" ? "+" : m.tipo === "GASTO" ? "−" : "";
  return m.categoria + " · " + signo + fmtMonto(m.monto, m.cuenta) + " · " + CUENTAS[m.cuenta] + (m.destino ? " → " + CUENTAS[m.destino] : "");
}
function textoAnotado(filas, sal, est, reparto) {
  const t = [];
  for (const m of filas) t.push("Anotado: " + NOM_TIPO[m.tipo] + " " + (m.ambito === "NEGOCIO" ? "del negocio" : "personal") + "\n" + lineaMov(m));
  const cs = [...new Set(filas.flatMap((m) => [m.cuenta, m.destino]).filter(Boolean))];
  t.push(cs.map((c) => CUENTAS[c] + " queda en " + fmtMonto(sal[c].monto, c)).join("\n"));
  const extra = [];
  extra.push("Gastos personales del mes: " + fmtMonto(est.gasto_personal));
  if (est.fijos_falta > 0) extra.push("Fijos por pagar: " + fmtMonto(est.fijos_falta));
  if (est.ahorro.meta) extra.push("Ahorro: " + fmtMonto(est.ahorro.ahorrado) + " de " + fmtMonto(est.ahorro.meta) + " (" + est.ahorro.pct + " %)");
  t.push(extra.join("\n"));
  if (reparto && reparto.lineas.length > 1) t.push("Sugerencia para esta plata:\n" + reparto.lineas.map((l) => "• " + l.nombre + ": " + fmtMonto(l.monto) + " (" + l.porque + ")").join("\n"));
  return t.join("\n\n");
}
function textoSaldo(sal, est) {
  const l = ["Resumen de hoy", Object.keys(CUENTAS).filter((c) => c !== "AHORRO").map((c) => CUENTAS[c] + ": " + fmtMonto(sal[c].monto, c)).join("\n")];
  const x = ["Gastos personales del mes: " + fmtMonto(est.gasto_personal)];
  if (est.ahorro.meta) x.push("Ahorro: " + fmtMonto(est.ahorro.ahorrado) + " de " + fmtMonto(est.ahorro.meta) + " (" + est.ahorro.pct + " %)");
  for (const f of est.fijos.filter((f) => f.falta > 0)) x.push(f.nombre + ": faltan " + fmtMonto(f.falta) + (f.dias != null ? (f.dias < 0 ? " (venció)" : " (vence en " + f.dias + " días)") : ""));
  for (const d of est.deudas.filter((d) => d.falta_mes > 0)) x.push("Cuota " + d.nombre + ": faltan " + fmtMonto(d.falta_mes));
  if (est.deuda_total) x.push("Deudas por pagar: " + fmtMonto(est.deuda_total));
  l.push(x.join("\n"));
  return l.join("\n\n");
}

// ---------------------------------------------------------------- IA: revisar, asesorar y aprender
const corto = (s, n = 160) => str(s).replace(/\s+/g, " ").slice(0, n);
const quien = (env) => esDueno(env) ? null : { nombre: env.__nombre };
async function iaActiva(env) { return (await leerJson(env, "ia", {})).activa !== false; }
async function memoriaIA(env) { return { reglas: (await leerJson(env, "reglas", [])).map((r) => r.texto), ejemplos: await leerJson(env, "ejemplos", []) }; }
const esPregunta = (t) => /[?¿]/.test(t) || /^(cuanto|como|que |qué|puedo|deberia|me alcanza|en que|cual|por que|dame|ayudame|analiza|consejo|explicame|dime)/.test(sinT(t));

// Lo que dice la IA se revisa como si lo hubiera escrito una persona: solo cuentas y categorías que existen.
function normalizarIA(lista, cfg) {
  const out = [], manana = new Date(Date.now() + 19 * 3600000).toISOString().slice(0, 10), haceUnAno = new Date(Date.now() - 366 * 86400000).toISOString().slice(0, 10);
  for (const x of (Array.isArray(lista) ? lista : []).slice(0, 10)) {
    if (!x || typeof x !== "object") continue;
    let tipo = CATEGORIAS[str(x.tipo).toUpperCase()] ? str(x.tipo).toUpperCase() : "GASTO", ambito = str(x.ambito).toUpperCase() === "NEGOCIO" ? "NEGOCIO" : "PERSONAL";
    let cuenta = CUENTAS[str(x.cuenta).toUpperCase()] ? str(x.cuenta).toUpperCase() : null, destino = CUENTAS[str(x.destino).toUpperCase()] ? str(x.destino).toUpperCase() : null;
    let categoria = limpio(x.categoria, 60);
    if (/^deuda/i.test(categoria)) {
      const d = cfg.deudas.find((d) => sinT(categoria).includes(sinT(d.nombre)));
      tipo = "GASTO"; ambito = "PERSONAL"; categoria = d ? "Deuda: " + d.nombre : "Deuda";
    } else {
      const l = CATEGORIAS[tipo][ambito];
      if (!l.includes(categoria)) categoria = l.find((c) => sinT(c) === sinT(categoria)) || l.find((c) => /^Otros/.test(c)) || l[l.length - 1];
    }
    if (tipo === "TRASLADO" && categoria === "Ahorro") { destino = "AHORRO"; ambito = "PERSONAL"; }
    if (tipo !== "TRASLADO") destino = null;
    if (tipo !== "TRASLADO" && cuenta === "AHORRO") cuenta = null;
    const monto = Number(x.monto);
    if (!(monto > 0) || monto > 1e10) continue;
    const f = str(x.fecha), fecha = /^\d{4}-\d{2}-\d{2}$/.test(f) && f <= manana && f >= haceUnAno ? f : hoyCo();
    out.push({ tipo, ambito, categoria, cuenta, destino, monto: EN_USD(cuenta) ? Math.round(monto * 100) / 100 : Math.round(monto), nota: limpio(x.nota, 120), fecha });
  }
  return out;
}
function cambiosIA(a, b) {
  if (a.length !== b.length) return ["El robot vio " + a.length + " y la IA " + b.length + (b.length === 1 ? " movimiento." : " movimientos.")];
  const nom = { tipo: "Tipo", ambito: "De", categoria: "Categoría", cuenta: "Cuenta", monto: "Valor" };
  const v = (k, x, m) => x == null || x === "" ? "sin " + nom[k].toLowerCase() : k === "monto" ? fmtMonto(x, m.cuenta) : k === "cuenta" ? CUENTAS[x] : k === "tipo" ? NOM_TIPO[x] : k === "ambito" ? (x === "NEGOCIO" ? "negocio" : "personal") : x;
  const l = [];
  a.forEach((x, i) => { for (const k of Object.keys(nom)) if (String(x[k] == null ? "" : x[k]) !== String(b[i][k] == null ? "" : b[i][k])) l.push(nom[k] + ": " + v(k, x[k], x) + " → " + v(k, b[i][k], b[i])); });
  return l.slice(0, 8);
}

// Entender un texto o una foto: el robot primero; la IA revisa (si está prendida). Devuelve lo mismo que interpretar + ia.
async function entender(env, texto, imagen) {
  const cfg = await config(env);
  const robot = imagen ? { movs: [], dudas: [] } : interpretar(texto, cfg.deudas);
  const res = { movs: robot.movs, dudas: robot.dudas, pregunta: false, ia: null, ia_error: "" };
  if (!imagen && !(await iaActiva(env))) { res.pregunta = !robot.movs.length && esPregunta(texto); return res; }
  const mem = await memoriaIA(env);
  const sys = sistemaRevisar({ categorias: CATEGORIAS, deudas: cfg.deudas.map((d) => d.nombre), ...mem, foto: !!imagen, quien: quien(env) });
  const pide = imagen ? "Foto del recibo." + (str(texto) ? " Texto que mandó con la foto: «" + limpio(texto, 300) + "»" : "")
    : "Escribió: «" + limpio(texto, 300) + "»\nEl robot entendió: " + JSON.stringify(robot.movs.map(({ nota, ...m }) => m));
  try {
    const r = await pedirIA(env, imagen ? "foto" : "texto", { sys, turnos: [{ yo: true, texto: pide }], json: true, imagen }, imagen ? 55000 : 40000,
      (t) => { const o = leerJsonIA(t); return !!o && (Array.isArray(o.movimientos) || o.pregunta === true); });
    const o = leerJsonIA(r.texto), movs = o.pregunta === true ? [] : normalizarIA(o.movimientos, cfg);
    res.ia = { modelo: r.modelo, seg: r.seg, comentario: corto(o.comentario, 220), cambios: [] };
    if (o.pregunta === true && !imagen) { res.pregunta = true; res.movs = []; res.dudas = []; return res; }
    if (!movs.length) { res.dudas = [corto(o.duda, 200) || (imagen ? "No pude leer un valor en la foto. Escríbelo o manda otra más clara." : robot.dudas[0] || "No encontré el valor.")]; if (!imagen) res.movs = robot.movs; return res; }
    res.ia.cambios = imagen ? [] : cambiosIA(robot.movs, movs);
    res.movs = movs;
    res.dudas = [];
    if (corto(o.duda)) res.dudas.push(corto(o.duda, 200));
    if (movs.some((m) => !m.cuenta)) res.dudas.push("¿De qué cuenta salió o a cuál entró?");
  } catch (e) {
    if (imagen) throw new Error("No pude leer la foto (" + corto(e.message, 200) + ").");
    res.ia_error = "La IA no respondió (" + corto(e.message, 200) + "). Quedó lo que entendió el robot.";
    res.pregunta = !robot.movs.length && esPregunta(texto);
  }
  return res;
}

async function datosAsesor(env, tasa) {
  const cfg = await config(env), sal = await saldos(env), est = await estadoMes(env, cfg, sal);
  const movs = (await env.DB.prepare("SELECT fecha, tipo, ambito, categoria, cuenta, destino, monto, nota FROM fin_movs WHERE anulado = 0 AND persona = ? ORDER BY fecha DESC, creado DESC LIMIT 80").bind(per(env)).all()).results || [];
  let caja = await cajaServer(env);
  if (caja && JSON.stringify(caja).length > 8000) caja = { tasa: caja.tasa, paneles: caja.paneles, resumen: caja.resumen };
  return { saldos: Object.fromEntries(Object.entries(sal).map(([k, v]) => [k, v.monto])), dolar_hoy: tasa || (caja && caja.tasa) || null, config: cfg, mes: { ...est, movs: undefined }, movs, caja };
}
// Asesor: contesta con los datos de verdad. La conversación (app y Telegram juntas) se guarda corta.
async function asesor(env, mensaje, origen, tasa) {
  mensaje = str(mensaje).slice(0, 1000);
  if (!mensaje) throw new Error("Escribe tu pregunta.");
  if (!(await iaActiva(env))) throw new Error("La IA está apagada. Préndela en la página de cuentas.");
  const hist = await leerJson(env, "chat", []), mem = await memoriaIA(env);
  const turnos = hist.slice(-8).map((x) => ({ yo: !!x.yo, texto: str(x.texto).slice(0, 1500) }));
  while (turnos.length && !turnos[0].yo) turnos.shift();
  turnos.push({ yo: true, texto: mensaje });
  const r = await pedirIA(env, "texto", { sys: sistemaAsesor({ reglas: mem.reglas, datos: await datosAsesor(env, tasa), quien: quien(env) }), turnos, json: false }, 60000);
  const resp = r.texto.replace(/\*\*/g, "").replace(/^#+\s*/gm, "").slice(0, 3500);
  const t = new Date().toISOString();
  hist.push({ yo: true, texto: mensaje, t, origen }, { yo: false, texto: resp, t, modelo: r.modelo });
  await poner(env, "chat", hist.slice(-30));
  return { respuesta: resp, modelo: r.modelo, seg: r.seg };
}
async function agregarRegla(env, texto) {
  texto = str(texto).replace(/[<>`\\]/g, "").slice(0, 200);
  if (texto.length < 4) throw new Error("Escribe la regla completa.");
  const l = await leerJson(env, "reglas", []);
  if (l.length >= 40) throw new Error("Ya tienes 40 reglas. Borra alguna primero.");
  l.push({ texto, t: new Date().toISOString() });
  await poner(env, "reglas", l);
  return l;
}
async function aprenderEjemplo(env, texto, movs) {
  texto = limpio(texto, 200);
  if (!texto || !movs.length) return;
  const l = (await leerJson(env, "ejemplos", [])).filter((e) => e.texto !== texto);
  l.push({ texto, movs: movs.map((m) => ({ tipo: m.tipo, ambito: m.ambito, categoria: m.categoria, cuenta: m.cuenta, destino: m.destino || undefined, monto: m.monto })) });
  await poner(env, "ejemplos", l.slice(-20));
}

// ---------------------------------------------------------------- Telegram (bot aparte)
async function tg(env, metodo, cuerpo, token) {
  token = token || await descifrar(env, await leer(env, "tg_token"));
  if (!token) return null;
  const r = await fetch(TG_API + "/bot" + token + "/" + metodo, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(cuerpo) });
  return r.json().catch(() => null);
}
const BOTONES_CUENTA = (pre) => ({ inline_keyboard: [[{ text: "Bold (negocio)", callback_data: pre + "BOLD" }], [{ text: "Nequi", callback_data: pre + "NEQUI" }, { text: "Bancolombia", callback_data: pre + "BANCOLOMBIA" }], [{ text: "Efectivo", callback_data: pre + "EFECTIVO" }, { text: "Binance", callback_data: pre + "BINANCE" }], [{ text: "Cancelar", callback_data: "x" }]] });
// Telegram deja máximo 64 letras por botón: se manda el primero y se deshace todo lo que se anotó junto con él.
const BOTON_DESHACER = (ids) => ({ inline_keyboard: [[{ text: "Deshacer", callback_data: "u:" + ids[0] }]] });
const AYUDA = "Escríbeme como hablas y lo anoto en tus cuentas:\n• gasolina 40 mil nequi\n• almuerzo 15 efectivo\n• me pagaron un remoto 60 mil nequi\n• cuota del carro 850 bancolombia\n• ahorré 100 mil de nequi\n• recargué heart 50 usd\n\nTambién puedes:\n• mandarme la foto de un recibo o pantallazo de Nequi\n• mandarme una nota de voz\n• preguntarme: «¿cómo voy este mes?», «¿cuánto puedo gastar?»\n• enseñarme: «regla: la gasolina siempre es de Nequi»\n\nPalabras: «saldo» (resumen), «deshacer» (borra lo último), «reglas», «ayuda».";
// Baja un archivo que mandaron al bot (foto o nota de voz).
async function bajarTg(env, fileId) {
  const f = await tg(env, "getFile", { file_id: fileId });
  if (!f || !f.ok || !f.result || !f.result.file_path) throw new Error("Telegram no me dio el archivo.");
  const token = await descifrar(env, await leer(env, "tg_token"));
  const r = await fetch(TG_API + "/file/bot" + token + "/" + f.result.file_path);
  if (!r.ok) throw new Error("No pude bajar el archivo.");
  const buf = await r.arrayBuffer();
  if (buf.byteLength > 8e6) throw new Error("El archivo es muy pesado.");
  const ext = f.result.file_path.split(".").pop().toLowerCase();
  const mime = { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", oga: "audio/ogg", ogg: "audio/ogg", opus: "audio/ogg", mp3: "audio/mpeg", m4a: "audio/mp4", wav: "audio/wav" }[ext] || "application/octet-stream";
  return { mime, b64: b64(buf) };
}
const cortoTg = (t) => t.length > 4000 ? t.slice(0, 3990) + "…" : t;

async function anotarYResponder(env, movs, origen) {
  const filas = await guardarMovs(env, movs, origen);
  const cfg = await config(env), sal = await saldos(env), est = await estadoMes(env, cfg, sal);
  const ingreso = filas.filter((m) => m.tipo === "INGRESO" && !EN_USD(m.cuenta));
  let reparto = null;
  if (ingreso.length) {
    const caja = await cajaServer(env), neto = ingreso.reduce((n, m) => n + m.monto, 0) - filas.filter((m) => m.tipo === "GASTO" && !EN_USD(m.cuenta)).reduce((n, m) => n + m.monto, 0);
    if (neto > 0) reparto = repartir(neto, est, caja, ingreso.some((m) => m.ambito === "NEGOCIO"));
  }
  return { filas, sal, est, reparto, texto: textoAnotado(filas, sal, est, reparto) };
}
async function nombreSocio(env, id) {
  try { const r = await env.DB.prepare("SELECT usuario FROM socios_pases WHERE socio_id = ? ORDER BY vence DESC LIMIT 1").bind(Number(id)).first(); return r ? r.usuario : "Socio"; } catch (_) { return "Socio"; }
}
async function cajaServer(env) { if (!esDueno(env)) return null; try { const r = await env.DB.prepare("SELECT v FROM auto_config WHERE k = 'caja_server'").first(); return r ? JSON.parse(r.v) : null; } catch (_) { return null; } }

async function webhookTelegram(request, env) {
  // El dueño usa /fin/tg; un socio, /fin/tg/s<id> (su propio bot).
  const secreto = await leer(env, "tg_secreto");
  if (!secreto || !iguales(str(request.headers.get("X-Telegram-Bot-Api-Secret-Token")), secreto)) return new Response("no", { status: 403 });
  const u = await request.json().catch(() => ({}));
  // Si la IA tarda, Telegram puede mandar lo mismo otra vez: cada aviso se atiende una sola vez.
  if (u.update_id) {
    const ult = Number(await leer(env, "tg_ult")) || 0;
    if (Number(u.update_id) <= ult) return new Response("ok");
    await poner(env, "tg_ult", String(u.update_id));
  }
  const chat = await leer(env, "tg_chat");
  // Botones
  if (u.callback_query) {
    const q = u.callback_query, de = String(q.message && q.message.chat && q.message.chat.id), d = str(q.data);
    await tg(env, "answerCallbackQuery", { callback_query_id: q.id });
    if (!chat || de !== chat) return new Response("ok");
    const editar = (text, markup) => tg(env, "editMessageText", { chat_id: chat, message_id: q.message.message_id, text, reply_markup: markup || { inline_keyboard: [] } });
    if (d === "x") { await quitar(env, "tg_pend"); await editar("Cancelado. No anoté nada."); }
    else if (d.startsWith("c:")) {
      const pend = await leerJson(env, "tg_pend", null), c = d.slice(2);
      if (!pend || !CUENTAS[c]) { await editar("Eso ya no está pendiente. Escríbelo otra vez."); return new Response("ok"); }
      for (const m of pend.movs) if (!m.cuenta) m.cuenta = c;
      await quitar(env, "tg_pend");
      try { const r = await anotarYResponder(env, pend.movs, "TELEGRAM"); await editar(r.texto, BOTON_DESHACER(r.filas.map((f) => f.id))); }
      catch (e) { await editar("No pude anotarlo: " + e.message); }
    } else if (d.startsWith("u:")) {
      const id = d.slice(2);
      if (/^FM-[a-z0-9-]+$/i.test(id)) await env.DB.prepare("UPDATE fin_movs SET anulado = 1 WHERE creado = (SELECT creado FROM fin_movs WHERE id = ?1 AND persona = ?2) AND persona = ?2 AND origen = 'TELEGRAM'").bind(id, per(env)).run();
      await editar("Deshecho. Lo borré de tus cuentas.");
    }
    return new Response("ok");
  }
  const msg = u.message;
  if (!msg || !msg.chat) return new Response("ok");
  const de = String(msg.chat.id), texto = str(msg.text);
  // Vincular: /start <código> que muestra la página de cuentas. Mientras no esté vinculado no se le responde a nadie.
  if (!chat) {
    const codigo = await leer(env, "tg_codigo"), m = texto.match(/^\/start\s+([A-Za-z0-9]{6,40})$/);
    if (codigo && m && iguales(m[1], codigo) && msg.chat.type === "private") {
      await poner(env, "tg_chat", de); await quitar(env, "tg_codigo");
      await tg(env, "sendMessage", { chat_id: de, text: "Listo, este chat quedó unido a tus cuentas de Zona GSM.\n\n" + AYUDA });
    }
    return new Response("ok");
  }
  if (de !== chat) return new Response("ok");
  const enviar = (text, reply_markup) => tg(env, "sendMessage", { chat_id: chat, text: cortoTg(text), reply_markup });
  const escribiendo = () => tg(env, "sendChatAction", { chat_id: chat, action: "typing" });
  try {
    // Foto de un recibo
    const foto = msg.photo && msg.photo.length ? msg.photo[msg.photo.length - 1] : msg.document && /^image\//.test(str(msg.document.mime_type)) ? msg.document : null;
    if (foto) {
      if (foto.file_size > 8e6) { await enviar("La foto es muy pesada. Mándala como foto normal, no como archivo."); return new Response("ok"); }
      await escribiendo();
      const r = await entender(env, str(msg.caption), await bajarTg(env, foto.file_id));
      await seguirConMovs(env, r, enviar);
      return new Response("ok");
    }
    // Nota de voz
    const voz = msg.voice || msg.audio;
    if (voz) {
      if (voz.duration > 180) { await enviar("La nota es muy larga. Mándame notas de máximo 3 minutos."); return new Response("ok"); }
      await escribiendo();
      const audio = await bajarTg(env, voz.file_id);
      if (!/^audio\//.test(audio.mime)) audio.mime = "audio/ogg";
      const r = await pedirIA(env, "voz", { sys: "Transcribes notas de voz en español de Colombia.", turnos: [{ yo: true, texto: "Escribe exactamente lo que dice este audio, en español. Solo el texto, sin comillas ni explicaciones." }], audio }, 50000);
      const dicho = str(r.texto).replace(/^["«]|["»]$/g, "").slice(0, 600);
      if (!dicho) { await enviar("No entendí la nota. Intenta otra vez, más despacio."); return new Response("ok"); }
      await enviar("Escuché: «" + dicho + "»");
      await procesarTexto(env, dicho, enviar, escribiendo);
      return new Response("ok");
    }
    if (!texto) { await enviar("Mándame texto, una foto de un recibo o una nota de voz."); return new Response("ok"); }
    await procesarTexto(env, texto, enviar, escribiendo);
  } catch (e) { await enviar("No pude: " + corto(e.message, 300)); }
  return new Response("ok");
}

async function procesarTexto(env, texto, enviar, escribiendo) {
  const t = sinT(texto);
  if (/^\/?(start|ayuda|help)\b/.test(t)) return enviar(AYUDA);
  if (/^\/?(saldo|resumen|cuentas|como voy)$/.test(t.replace(/[?¿!.]/g, "").trim())) {
    const cfg = await config(env), sal = await saldos(env);
    return enviar(textoSaldo(sal, await estadoMes(env, cfg, sal)));
  }
  if (/^\/?(deshacer|borrar lo ultimo)\b/.test(t)) {
    const ult = await env.DB.prepare("SELECT * FROM fin_movs WHERE anulado = 0 AND persona = ? AND origen = 'TELEGRAM' ORDER BY creado DESC LIMIT 1").bind(per(env)).first();
    if (!ult) return enviar("No hay nada tuyo de Telegram para deshacer.");
    await env.DB.prepare("UPDATE fin_movs SET anulado = 1 WHERE id = ?").bind(ult.id).run();
    return enviar("Deshecho: " + lineaMov(ult));
  }
  if (/^\/?reglas$/.test(t)) {
    const l = await leerJson(env, "reglas", []);
    return enviar(l.length ? "Tus reglas para la IA:\n" + l.map((r, i) => (i + 1) + ". " + r.texto).join("\n") + "\n\nPara borrar una: «borra la regla 2»." : "Todavía no tienes reglas. Ejemplo: «regla: la gasolina siempre es de Nequi».");
  }
  const borra = t.match(/^(borra|quita|olvida)( la)? regla (\d+)/);
  if (borra) {
    const l = await leerJson(env, "reglas", []), i = Number(borra[3]) - 1;
    if (!l[i]) return enviar("No hay regla " + (i + 1) + ". Escribe «reglas» para verlas.");
    const [x] = l.splice(i, 1); await poner(env, "reglas", l);
    return enviar("Borré la regla: " + x.texto);
  }
  const regla = str(texto).match(/^\s*(regla|recuerda que|aprende que|ten en cuenta que)\s*[:,]?\s*([\s\S]+)/i);
  if (regla) { const l = await agregarRegla(env, regla[2]); return enviar("Aprendido. Regla " + l.length + ": " + l[l.length - 1].texto); }
  await escribiendo();
  const r = await entender(env, texto);
  if (r.pregunta) {
    try { const a = await asesor(env, texto, "TELEGRAM"); return enviar(a.respuesta); }
    catch (e) { return enviar(corto(e.message, 300)); }
  }
  return seguirConMovs(env, r, enviar);
}

// Después de entender: pide la cuenta si falta, pregunta lo que no está claro o anota con botón para deshacer.
async function seguirConMovs(env, r, enviar) {
  const nota = r.ia && r.ia.comentario ? "\n\nIA: " + r.ia.comentario : "";
  if (!r.movs.length) return enviar((r.dudas[0] || AYUDA) + nota);
  if (r.movs.some((m) => !m.cuenta)) {
    await poner(env, "tg_pend", { movs: r.movs, t: Date.now() });
    return enviar("Entendí: " + r.movs.map((m) => NOM_TIPO[m.tipo] + " " + m.categoria + " " + fmtMonto(m.monto, m.cuenta || "NEQUI")).join(" y ") + "." + nota + "\n¿De qué cuenta?", BOTONES_CUENTA("c:"));
  }
  const otras = r.dudas.filter((d) => !/cuenta/.test(d));
  if (otras.length) return enviar(otras[0] + nota);
  try { const a = await anotarYResponder(env, r.movs, "TELEGRAM"); return enviar(a.texto + nota, BOTON_DESHACER(a.filas.map((f) => f.id))); }
  catch (e) { return enviar("No pude anotarlo: " + e.message); }
}

// ---------------------------------------------------------------- avisos automáticos del bot
// El Worker se despierta cada hora (cron). A la hora que eligió el dueño le manda el resumen del día; el día 1, además,
// el cierre del mes anterior con el consejo del asesor. Cada aviso sale una sola vez por día (fin_config aviso_*).
const AVISOS_DEF = { activo: true, hora: 7, cierre: true, consejo: true };
async function avisosCfg(env) { return { ...AVISOS_DEF, ...(await leerJson(env, "avisos", {})) }; }
const horaCo = (t = Date.now()) => new Date(t - 5 * 3600000).getUTCHours();
const mesAnterior = () => { const [a, m] = hoyCo().split("-").map(Number); return new Date(Date.UTC(a, m - 2, 1)).toISOString().slice(0, 7); };

// Gasto de esta semana por categoría contra el promedio de las 4 semanas anteriores.
async function gastoRaro(env) {
  const hoy = hoyCo(), dia = (n) => new Date(Date.parse(hoy) - n * 86400000).toISOString().slice(0, 10);
  const filas = (await env.DB.prepare("SELECT fecha, categoria, monto, cuenta FROM fin_movs WHERE anulado = 0 AND persona = ? AND tipo = 'GASTO' AND ambito = 'PERSONAL' AND fecha > ?").bind(per(env), dia(35)).all()).results || [];
  const semana = {}, antes = {};
  for (const f of filas) {
    if (EN_USD(f.cuenta) || /^Deuda|^Arriendo$|^Internet$|^Servicios$/.test(f.categoria)) continue;
    const c = f.categoria; if (f.fecha > dia(7)) semana[c] = (semana[c] || 0) + f.monto; else antes[c] = (antes[c] || 0) + f.monto;
  }
  if (!filas.some((f) => f.fecha <= dia(14))) return [];   // muy poca historia para comparar
  return Object.entries(semana).map(([c, n]) => ({ c, n, prom: (antes[c] || 0) / 4 })).filter((x) => x.n >= 50000 && x.n > Math.max(x.prom * 1.5, x.prom + 30000))
    .sort((a, b) => b.n - a.n).slice(0, 3)
    .map((x) => "Ojo: esta semana llevas " + fmtMonto(x.n) + " en " + x.c + (x.prom > 0 ? " (lo normal es " + fmtMonto(x.prom) + ")" : " y casi nunca gastas en eso") + ".");
}
async function consejoCorto(env, pedido, presupuesto) {
  try {
    const mem = await memoriaIA(env);
    const r = await pedirIA(env, "texto", { sys: sistemaAsesor({ reglas: mem.reglas, datos: await datosAsesor(env), quien: quien(env) }), turnos: [{ yo: true, texto: pedido }], json: false }, presupuesto);
    return r.texto.replace(/\*\*/g, "").replace(/^#+\s*/gm, "").trim().slice(0, 1200);
  } catch (_) { return ""; }
}
export async function textoResumenDia(env, conConsejo) {
  const cfg = await config(env), sal = await saldos(env), est = await estadoMes(env, cfg, sal);
  const pesos = ["BOLD", "NEQUI", "BANCOLOMBIA", "EFECTIVO"].reduce((n, c) => n + sal[c].monto, 0);
  const l = ["Buenos días. Así amaneces:", "Plata en cuentas: " + fmtMonto(pesos) + (sal.BINANCE.monto ? " + " + fmtMonto(sal.BINANCE.monto, "BINANCE") : "")];
  const pronto = [...est.fijos.filter((f) => f.falta > 0).map((f) => ({ n: f.nombre, v: f.falta, d: f.dias })), ...est.deudas.filter((d) => d.falta_mes > 0).map((d) => ({ n: "Cuota " + d.nombre, v: d.falta_mes, d: d.dias }))]
    .filter((x) => x.d != null && x.d <= 3).sort((a, b) => a.d - b.d);
  if (pronto.length) l.push("Vence pronto:\n" + pronto.map((x) => "• " + x.n + ": " + fmtMonto(x.v) + (x.d < 0 ? " (ya venció hace " + -x.d + (x.d === -1 ? " día)" : " días)") : x.d === 0 ? " (HOY)" : x.d === 1 ? " (mañana)" : " (en " + x.d + " días)")).join("\n"));
  const mes = ["Gastos personales del mes: " + fmtMonto(est.gasto_personal)];
  if (est.fijos_falta + est.cuotas_falta > 0) mes.push("Falta pagar este mes: " + fmtMonto(est.fijos_falta + est.cuotas_falta));
  if (est.ahorro.meta) mes.push("Ahorro del mes: " + fmtMonto(est.ahorro.mes) + " de " + fmtMonto(est.ahorro.cuota_mes) + " · total " + est.ahorro.pct + " % de la meta");
  l.push(mes.join("\n"));
  const raro = await gastoRaro(env);
  if (raro.length) l.push(raro.join("\n"));
  if (conConsejo) { const c = await consejoCorto(env, "Dame UN solo consejo para hoy, de máximo 2 líneas, basado en mis números. Sin saludo.", 40000); if (c) l.push("Consejo: " + c); }
  return l.join("\n\n");
}
export async function textoCierreMes(env, mes) {
  const cfg = await config(env), sal = await saldos(env), est = await estadoMes(env, cfg, sal, mes);
  const [a, m] = mes.split("-").map(Number), nom = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"][m - 1];
  const l = ["Cierre de " + nom + " " + a];
  const x = ["Gastos personales: " + fmtMonto(est.gasto_personal)];
  if (est.ingreso_personal) x.push("Ingresos personales: " + fmtMonto(est.ingreso_personal));
  if (est.ingreso_negocio || est.gasto_negocio) x.push("Trabajos anotados: " + fmtMonto(est.ingreso_negocio) + " de ingreso, " + fmtMonto(est.gasto_negocio) + " de costos");
  x.push("Ahorraste: " + fmtMonto(est.ahorro.mes));
  const sinPagar = [...est.fijos.filter((f) => f.falta > 0).map((f) => f.nombre), ...est.deudas.filter((d) => d.falta_mes > 0).map((d) => "cuota " + d.nombre)];
  x.push(sinPagar.length ? "Quedó sin pagar (o sin anotar): " + sinPagar.join(", ") : "Fijos y cuotas: todo pagado");
  l.push(x.join("\n"));
  const cats = Object.entries(est.por_categoria).sort((p, q) => q[1] - p[1]).slice(0, 4);
  if (cats.length) l.push("Donde más se fue:\n" + cats.map(([c, n]) => "• " + c + ": " + fmtMonto(n)).join("\n"));
  const c = await consejoCorto(env, "Hoy es día 1. Haz el balance sincero del mes " + mes + " (los datos de 'mes' son del mes en curso; usa los movimientos de " + mes + ") y dime en máximo 5 líneas qué hice bien, qué hice mal y qué cambiar este mes para llegar a la meta de ahorro y bajar deudas.", 60000);
  if (c) l.push("Tu asesor dice:\n" + c);
  return l.join("\n\n");
}
// Lo llama el cron cada hora: el dueño y cada socio que tenga su bot.
export async function avisosFinanzas(env, ahora = Date.now()) {
  await preparar(env);
  const socios = ((await env.DB.prepare("SELECT k FROM fin_config WHERE k LIKE 's%:tg_chat'").all()).results || []).map((r) => r.k.split(":")[0]).filter((x) => /^s\d+$/.test(x));
  const res = [await avisosDe(env, ahora)];
  for (const sx of socios) {
    try { res.push(await avisosDe(comoPersona(env, { socio_id: sx.slice(1), usuario: await nombreSocio(env, sx.slice(1)) }), ahora)); } catch (e) { res.push("error " + sx); }
  }
  return res.join(" | ");
}
async function avisosDe(env, ahora) {
  const chat = await leer(env, "tg_chat");
  if (!chat) return "sin bot";
  const a = await avisosCfg(env);
  if (!a.activo || horaCo(ahora) !== a.hora) return "no es la hora";
  const hoy = hoyCo(), hechos = [];
  if (await leer(env, "aviso_dia") !== hoy) {
    await poner(env, "aviso_dia", hoy);
    await tg(env, "sendMessage", { chat_id: chat, text: cortoTg(await textoResumenDia(env, a.consejo)) });
    hechos.push("resumen");
  }
  if (a.cierre && hoy.endsWith("-01") && await leer(env, "aviso_cierre") !== hoy) {
    await poner(env, "aviso_cierre", hoy);
    await tg(env, "sendMessage", { chat_id: chat, text: cortoTg(await textoCierreMes(env, mesAnterior())) });
    hechos.push("cierre");
  }
  return hechos.join(",") || "ya enviado";
}

// ---------------------------------------------------------------- rutas /fin/
// h = { json, esAdmin, ip, limitado, tasa, base } (base = dirección de este Worker, para el webhook)
export async function rutaFinanzas(request, env, url, h) {
  const p = url.pathname.replace(/\/+$/, "");
  if (!p.startsWith("/fin/")) return null;
  await preparar(env);
  const tgSocio = p.match(/^\/fin\/tg\/s(\d{1,9})$/);
  if (p === "/fin/tg" || tgSocio) {
    if (request.method !== "POST") return new Response("ok");
    return webhookTelegram(request, tgSocio ? comoPersona(env, { socio_id: tgSocio[1], usuario: await nombreSocio(env, tgSocio[1]) }) : env);
  }
  const { json } = h;
  // Dueño: clave del admin + Authenticator. Socio: su pase de zonagsmserver.com (ya pasó su Authenticator allá).
  const socio = !h.esAdmin() && h.socio ? await h.socio() : null;
  if (!h.esAdmin() && !socio) { if (h.limitado("finadm:" + h.ip, 20, 600000)) return json({ success: false, error: "Demasiados intentos." }, 429); return json({ success: false, error: "No autorizado" }, 401); }
  env = comoPersona(env, socio);
  const data = request.method === "POST" ? await request.json().catch(() => ({})) : {};
  if (socio) {
    if (p === "/fin/estado") return json({ success: true, totp: true, sesion: true, socio: true, nombre: env.__nombre });
    if (/^\/fin\/(totp|entrar|recuperar|salir)/.test(p)) return json({ success: false, error: "Esto es solo del dueño." }, 403);
  }
  const totp = socio ? "socio" : await leer(env, "totp");

  // --- Código de Google Authenticator (solo el dueño)
  if (p === "/fin/estado") return json({ success: true, totp: !!totp, sesion: await sesionValida(env, request) });
  if (p === "/fin/totp/nuevo" && request.method === "POST") {
    if (totp) return json({ success: false, error: "El código ya está activo." }, 409);
    const s = nuevoSecreto();
    await poner(env, "totp_pend", await cifrar(env, s));
    return json({ success: true, secreto: s, url: "otpauth://totp/Zona%20GSM:Cuentas?secret=" + s + "&issuer=Zona%20GSM%20Cuentas&digits=6&period=30" });
  }
  if (p === "/fin/totp/activar" && request.method === "POST") {
    if (totp) return json({ success: false, error: "El código ya está activo." }, 409);
    if (h.limitado("fintotp:" + h.ip, 10, 600000)) return json({ success: false, error: "Demasiados intentos. Espera 10 minutos." }, 429);
    const s = await descifrar(env, await leer(env, "totp_pend")), paso = await pasoTotp(s, data.codigo);
    if (!paso) return json({ success: false, error: "Ese código no es. Mira el número que muestra ahora Google Authenticator." }, 400);
    const rec = Array.from(crypto.getRandomValues(new Uint8Array(16)), (x) => B32[x & 31]).join("").match(/.{4}/g).join("-");
    await poner(env, "totp", await cifrar(env, s)); await poner(env, "totp_paso", String(paso)); await poner(env, "recuperacion", await sha("rec:" + rec.replace(/-/g, "")));
    await quitar(env, "totp_pend");
    return json({ success: true, recuperacion: rec, sesion: await nuevaSesion(env), horas: SESION_MS / 3600000 });
  }
  if (p === "/fin/entrar" && request.method === "POST") {
    if (h.limitado("finent:" + h.ip, 8, 600000)) return json({ success: false, error: "Demasiados intentos. Espera 10 minutos." }, 429);
    const s = await descifrar(env, totp);
    if (!s) return json({ success: false, error: "No se puede leer el código guardado (cambió la clave del admin). Usa tu código de recuperación.", recuperar: true }, 409);
    const paso = await pasoTotp(s, data.codigo), antes = Number(await leer(env, "totp_paso")) || 0;
    if (!paso || paso <= antes) return json({ success: false, error: paso ? "Ese código ya se usó. Espera el siguiente." : "Código incorrecto." }, 400);
    await poner(env, "totp_paso", String(paso));
    return json({ success: true, sesion: await nuevaSesion(env), horas: SESION_MS / 3600000 });
  }
  if (p === "/fin/recuperar" && request.method === "POST") {
    if (h.limitado("finrec:" + h.ip, 5, 3600000)) return json({ success: false, error: "Demasiados intentos. Espera una hora." }, 429);
    const guardado = await leer(env, "recuperacion"), dado = str(data.codigo).toUpperCase().replace(/[^A-Z2-7]/g, "");
    if (!guardado || !iguales(await sha("rec:" + dado), guardado)) return json({ success: false, error: "Ese código de recuperación no es." }, 400);
    await quitar(env, "totp", "totp_paso", "recuperacion");
    await env.DB.prepare("DELETE FROM fin_sesiones").run();
    return json({ success: true });
  }
  if (p === "/fin/salir" && request.method === "POST") {
    const t = str(request.headers.get("X-Fin"));
    if (/^[0-9a-f]{64}$/.test(t)) await env.DB.prepare("DELETE FROM fin_sesiones WHERE hash = ?").bind(await sha(t)).run();
    return json({ success: true });
  }

  // --- Lo demás pide el código activo y la sesión
  if (!totp) return json({ success: false, error: "Primero activa el código de Google Authenticator.", fin: "activar" }, 423);
  if (!socio && !await sesionValida(env, request)) return json({ success: false, error: "Escribe el código de Google Authenticator.", fin: "codigo" }, 423);

  if (p === "/fin/datos") {
    const cfg = await config(env), sal = await saldos(env), est = await estadoMes(env, cfg, sal);
    const desde = new Date(Date.now() - 100 * 86400000).toISOString().slice(0, 10);
    const movs = ((await env.DB.prepare("SELECT * FROM fin_movs WHERE anulado = 0 AND persona = ? AND fecha >= ? ORDER BY fecha DESC, creado DESC LIMIT 400").bind(per(env), desde).all()).results || [])
      .concat(await movsExcel(env, desde)).sort((a, b) => (b.fecha + b.creado).localeCompare(a.fecha + a.creado));
    const bot = await leer(env, "tg_bot");
    let tasa = 0; try { tasa = h.tasa ? Math.round(await h.tasa()) : 0; } catch (_) { /* sin dólar del día */ }
    return json({ success: true, persona: socio ? { socio: true, nombre: env.__nombre } : { socio: false }, config: cfg, saldos: sal, mes: { ...est, movs: undefined }, movs, tasa, cuentas: CUENTAS, categorias: CATEGORIAS,
      telegram: { bot: bot || "", unido: !!(await leer(env, "tg_chat")), codigo: bot && !(await leer(env, "tg_chat")) ? await leer(env, "tg_codigo") : "" },
      avisos: await avisosCfg(env),
      ia: { activa: await iaActiva(env), reglas: await leerJson(env, "reglas", []), ejemplos: (await leerJson(env, "ejemplos", [])).length, chat: (await leerJson(env, "chat", [])).slice(-20), ultimo: await ultimoModelo(env) } });
  }
  if (p === "/fin/config" && request.method === "POST") {
    const n = (v) => Math.round(num(v)) || 0, dia = (v) => { const d = Math.round(num(v)); return d >= 1 && d <= 31 ? d : null; };
    const fijos = (Array.isArray(data.fijos) ? data.fijos : []).slice(0, 20).map((f) => ({ nombre: limpio(f.nombre, 40), monto: n(f.monto), dia: dia(f.dia) })).filter((f) => f.nombre && f.monto > 0);
    const deudas = (Array.isArray(data.deudas) ? data.deudas : []).slice(0, 20).map((d) => ({ nombre: limpio(d.nombre, 40), total: n(d.total), cuota: n(d.cuota), dia: dia(d.dia), desde: /^\d{4}-\d{2}-\d{2}$/.test(str(d.desde)) ? str(d.desde) : hoyCo() })).filter((d) => d.nombre && d.total > 0);
    const a = data.ahorro || {}, ahorro = { meta: n(a.meta), fecha: /^\d{4}-\d{2}-\d{2}$/.test(str(a.fecha)) ? str(a.fecha) : "", inicial: n(a.inicial) };
    if (new Set(deudas.map((d) => sinT(d.nombre))).size !== deudas.length) return json({ success: false, error: "Dos deudas tienen el mismo nombre." }, 400);
    await poner(env, "config", { fijos, deudas, ahorro });
    return json({ success: true, config: { fijos, deudas, ahorro } });
  }
  if (p === "/fin/interpretar" && request.method === "POST") {
    if (h.limitado("finia:" + h.ip, 60, 600000)) return json({ success: false, error: "Muchos pedidos seguidos. Espera unos minutos." }, 429);
    return json({ success: true, ...(await entender(env, data.texto)) });
  }
  if (p === "/fin/foto" && request.method === "POST") {
    if (h.limitado("finia:" + h.ip, 60, 600000)) return json({ success: false, error: "Muchos pedidos seguidos. Espera unos minutos." }, 429);
    const mime = str(data.mime), img = str(data.imagen);
    if (!/^image\/(jpeg|png|webp)$/.test(mime) || !/^[A-Za-z0-9+/=]{100,}$/.test(img) || img.length > 8e6) return json({ success: false, error: "Manda una foto JPG o PNG de menos de 6 MB." }, 400);
    try { return json({ success: true, ...(await entender(env, data.texto, { mime, b64: img })) }); }
    catch (e) { return json({ success: false, error: e.message }, 503); }
  }
  if (p === "/fin/guardar" && request.method === "POST") {
    try {
      const movs = Array.isArray(data.movs) ? data.movs : [];
      const r = await anotarYResponder(env, movs, "APP");
      if (data.editado && str(data.texto)) await aprenderEjemplo(env, data.texto, r.filas);   // lo que corrigió a mano le enseña a la IA
      return json({ success: true, filas: r.filas, reparto: r.reparto, texto: r.texto });
    } catch (e) { return json({ success: false, error: e.message }, 400); }
  }
  if (p === "/fin/chat" && request.method === "POST") {
    if (h.limitado("finia:" + h.ip, 60, 600000)) return json({ success: false, error: "Muchos pedidos seguidos. Espera unos minutos." }, 429);
    let tasa = 0; try { tasa = h.tasa ? Math.round(await h.tasa()) : 0; } catch (_) { /* sin dólar */ }
    try { return json({ success: true, ...(await asesor(env, data.mensaje, "APP", tasa)) }); }
    catch (e) { return json({ success: false, error: corto(e.message, 300) }, 503); }
  }
  if (p === "/fin/chat/borrar" && request.method === "POST") { await quitar(env, "chat"); return json({ success: true }); }
  if (p === "/fin/reglas" && request.method === "POST") {
    if (str(data.agregar)) { try { return json({ success: true, reglas: await agregarRegla(env, data.agregar) }); } catch (e) { return json({ success: false, error: e.message }, 400); } }
    const l = await leerJson(env, "reglas", []), i = Number(data.borrar);
    if (Number.isInteger(i) && l[i]) { l.splice(i, 1); await poner(env, "reglas", l); }
    return json({ success: true, reglas: l });
  }
  if (p === "/fin/ejemplos/borrar" && request.method === "POST") { await quitar(env, "ejemplos"); return json({ success: true }); }
  if (p === "/fin/avisos" && request.method === "POST") {
    const hora = Math.round(Number(data.hora));
    const a = { activo: !!data.activo, hora: hora >= 0 && hora <= 23 ? hora : 7, cierre: data.cierre !== false, consejo: data.consejo !== false };
    await poner(env, "avisos", a);
    return json({ success: true, avisos: a });
  }
  if (p === "/fin/avisos/probar" && request.method === "POST") {
    if (h.limitado("finaviso:" + h.ip, 6, 600000)) return json({ success: false, error: "Espera unos minutos para probar otra vez." }, 429);
    const chat = await leer(env, "tg_chat");
    if (!chat) return json({ success: false, error: "Primero conecta tu bot de Telegram." }, 400);
    const a = await avisosCfg(env);
    const texto = data.tipo === "cierre" ? await textoCierreMes(env, mesAnterior()) : await textoResumenDia(env, a.consejo);
    const r = await tg(env, "sendMessage", { chat_id: chat, text: cortoTg(texto) });
    if (!r || !r.ok) return json({ success: false, error: "Telegram no lo recibió." }, 502);
    return json({ success: true });
  }
  if (p === "/fin/ia" && request.method === "POST") { await poner(env, "ia", { activa: !!data.activa }); return json({ success: true, activa: !!data.activa }); }
  if (p === "/fin/ia/probar" && request.method === "POST") {
    if (h.limitado("finprobar:" + h.ip, 6, 600000)) return json({ success: false, error: "Espera unos minutos para probar otra vez." }, 429);
    return json({ success: true, modelos: await probarIA(env) });
  }
  if (p === "/fin/cuadrar" && request.method === "POST") {
    const cuenta = str(data.cuenta).toUpperCase(), monto = num(data.monto);
    if (!CUENTAS[cuenta] || cuenta === "AHORRO" || !Number.isFinite(monto) || Math.abs(monto) > 1e11) return json({ success: false, error: "Escribe lo que ves en esa cuenta." }, 400);
    const v = EN_USD(cuenta) ? Math.round(monto * 100) / 100 : Math.round(monto), t = new Date().toISOString();
    if (esDueno(env)) await env.DB.prepare("INSERT OR REPLACE INTO cuentas_saldos (cuenta, monto, t) VALUES (?, ?, ?)").bind(cuenta, v, t).run();
    else { const c = await leerJson(env, "cuadre", {}); c[cuenta] = { cuenta, monto: v, t }; await poner(env, "cuadre", c); }
    return json({ success: true });
  }
  if (p === "/fin/anular" && request.method === "POST") {
    const r = await env.DB.prepare("UPDATE fin_movs SET anulado = 1 WHERE id = ? AND persona = ? AND anulado = 0").bind(str(data.id), per(env)).run();
    return json({ success: !!r.meta.changes, error: r.meta.changes ? undefined : "Ya estaba borrado." }, r.meta.changes ? 200 : 404);
  }
  if (p === "/fin/reparto" && request.method === "POST") {
    const cfg = await config(env), sal = await saldos(env), est = await estadoMes(env, cfg, sal);
    return json({ success: true, ...repartir(num(data.monto), est, await cajaServer(env), !!data.negocio) });
  }
  // Reparto de ganancia entre socios. El socio solo ve su línea; el dueño ve todo y cambia los % y anota los pagos.
  if (p === "/fin/ganancias" && request.method === "POST") {
    const g = await ganancias(env, data.mes);
    if (socio) { const yo = g.socios.find((x) => x.id === env.__per) || { pct: 0, toca: 0, pagado: 0, falta: 0 };
      return json({ success: true, mes: g.mes, ganancia: g.ganancia, ventas: g.ventas, yo: { pct: yo.pct, toca: yo.toca, pagado: yo.pagado, falta: yo.falta } }); }
    return json({ success: true, ...g, bold: await boldCfg(env) });
  }
  if (p === "/fin/ganancias/pct" && request.method === "POST") {
    if (socio) return json({ success: false, error: "Solo el dueño cambia los porcentajes." }, 403);
    const k = str(data.socio), v = Math.round(num(data.pct) * 10) / 10;
    if (!/^s\d+$/.test(k) || !(v >= 0 && v <= 100)) return json({ success: false, error: "Escribe un porcentaje de 0 a 100." }, 400);
    const pct = await leerJson(env, "socios_pct", {}); pct[k] = v;
    if (Object.values(pct).reduce((a, x) => a + Number(x), 0) > 100) return json({ success: false, error: "Entre los socios no pueden pasar del 100 %." }, 400);
    await poner(env, "socios_pct", pct);
    return json({ success: true });
  }
  if (p === "/fin/ganancias/pagar" && request.method === "POST") {
    if (socio) return json({ success: false, error: "Solo el dueño anota los pagos." }, 403);
    const k = str(data.socio), mes = str(data.mes);
    if (!/^s\d+$/.test(k) || !/^\d{4}-\d{2}$/.test(mes)) return json({ success: false, error: "Falta el socio o el mes." }, 400);
    const nom = ((await sociosLista(env)).find((x) => x.id === k) || { nombre: "Socio " + k.slice(1) }).nombre;
    try { await guardarMovs(env, [{ tipo: "GASTO", ambito: "NEGOCIO", categoria: "Reparto socio", cuenta: data.cuenta, monto: num(data.monto), nota: "[" + k + "] " + mes + " · " + nom }], "WEB"); }
    catch (e) { return json({ success: false, error: e.message }, 400); }
    return json({ success: true });
  }
  if (p === "/fin/bold" && request.method === "POST") {
    if (socio) return json({ success: false, error: "Solo el dueño." }, 403);
    const pct = num(data.pct), fijo = num(data.fijo);
    if (!(pct >= 0 && pct <= 20) || !(fijo >= 0 && fijo <= 50000)) return json({ success: false, error: "Revisa la comisión: % de 0 a 20 y fijo de 0 a 50.000." }, 400);
    await poner(env, "bold", { pct: Math.round(pct * 100) / 100, fijo: Math.round(fijo) });
    return json({ success: true });
  }
  if (p === "/fin/telegram" && request.method === "POST") {
    const token = str(data.token);
    if (!/^\d{6,12}:[A-Za-z0-9_-]{30,50}$/.test(token)) return json({ success: false, error: "Pega el token completo que te dio BotFather (números, dos puntos y letras)." }, 400);
    const yo = await tg(env, "getMe", {}, token);
    if (!yo || !yo.ok) return json({ success: false, error: "Telegram no aceptó ese token. Revísalo en BotFather." }, 400);
    const viejo = await leer(env, "tg_token");
    if (viejo && await descifrar(env, viejo) === token && await leer(env, "tg_chat")) return json({ success: true, bot: yo.result.username, unido: true });
    const secreto = azar(24), codigo = azar(8);
    const w = await tg(env, "setWebhook", { url: h.base + "/fin/tg" + (esDueno(env) ? "" : "/" + per(env)), secret_token: secreto, allowed_updates: ["message", "callback_query"], drop_pending_updates: true }, token);
    if (!w || !w.ok) return json({ success: false, error: "No pude conectar el bot: " + ((w && w.description) || "sin respuesta") }, 502);
    await poner(env, "tg_token", await cifrar(env, token)); await poner(env, "tg_secreto", secreto); await poner(env, "tg_codigo", codigo); await poner(env, "tg_bot", yo.result.username);
    await quitar(env, "tg_chat", "tg_pend");
    return json({ success: true, bot: yo.result.username, codigo, unido: false });
  }
  if (p === "/fin/telegram/quitar" && request.method === "POST") {
    await tg(env, "deleteWebhook", {});
    await quitar(env, "tg_token", "tg_secreto", "tg_codigo", "tg_bot", "tg_chat", "tg_pend", "tg_ult");
    return json({ success: true });
  }
  return json({ success: false, error: "No existe." }, 404);
}
