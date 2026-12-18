// Finanzas del dueño: página cuentas.zonagsm.site/cuentas y bot de Telegram aparte (no es el de avisos).
//
// Seguridad: además de la clave del admin, pide un código de Google Authenticator. El secreto del código y el token del bot
// se guardan cifrados con una llave que sale de ADMIN_TOKEN: si se cambia esa clave hay que volver a activar el código
// (con el código de recuperación que se muestra una sola vez).
//
// Libro: fin_movs (gastos, ingresos, traslados). El saldo de cada cuenta = lo último que anotó el dueño en el cuadre
// (cuentas_saldos) + lo que se movió después. Nada mueve dinero de verdad: solo se anota y se sugiere.
//
// El "robot" entiende textos como «gasolina 40 mil nequi» con reglas fijas (interpretar) y propone cómo repartir la plata
// que entra (repartir). La revisión con IA llega en la fase 2.

const enc = new TextEncoder();
const hex = (b) => Array.from(new Uint8Array(b), (x) => x.toString(16).padStart(2, "0")).join("");
const b64 = (b) => btoa(String.fromCharCode(...new Uint8Array(b)));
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

export const CUENTAS = { NEQUI: "Nequi", BANCOLOMBIA: "Bancolombia", EFECTIVO: "Efectivo", BINANCE: "Binance", AHORRO: "Ahorro" };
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
  await env.DB.batch([
    env.DB.prepare("CREATE TABLE IF NOT EXISTS fin_config (k TEXT PRIMARY KEY, v TEXT NOT NULL)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS fin_sesiones (hash TEXT PRIMARY KEY, vence INTEGER NOT NULL)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS fin_movs (id TEXT PRIMARY KEY, fecha TEXT NOT NULL, tipo TEXT NOT NULL, ambito TEXT NOT NULL, categoria TEXT NOT NULL, cuenta TEXT NOT NULL, destino TEXT, monto REAL NOT NULL, nota TEXT, origen TEXT NOT NULL, creado TEXT NOT NULL, anulado INTEGER NOT NULL DEFAULT 0)"),
    env.DB.prepare("CREATE INDEX IF NOT EXISTS fin_movs_fecha ON fin_movs (fecha)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS cuentas_saldos (cuenta TEXT PRIMARY KEY, monto REAL NOT NULL, t TEXT NOT NULL)"),
  ]);
  listo = true;
}
const leer = async (env, k) => { const r = await env.DB.prepare("SELECT v FROM fin_config WHERE k = ?").bind(k).first(); return r ? r.v : null; };
const leerJson = async (env, k, def) => { try { const v = await leer(env, k); return v ? JSON.parse(v) : def; } catch (_) { return def; } };
const poner = (env, k, v) => env.DB.prepare("INSERT OR REPLACE INTO fin_config (k, v) VALUES (?, ?)").bind(k, typeof v === "string" ? v : JSON.stringify(v)).run();
const quitar = (env, ...ks) => env.DB.batch(ks.map((k) => env.DB.prepare("DELETE FROM fin_config WHERE k = ?").bind(k)));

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
const CUENTA_REGLAS = [[/\bnequi\b/, "NEQUI"], [/\b(bancolombia|banco|transferencia|consignacion)\b/, "BANCOLOMBIA"], [/\b(efectivo|cash|billete|en mano|plata en mano)\b/, "EFECTIVO"], [/\b(binance|usdt|cripto)\b/, "BINANCE"], [/\b(ahorro|alcancia)\b/, "AHORRO"]];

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
  await env.DB.batch(filas.map((m) => env.DB.prepare("INSERT INTO fin_movs (id, fecha, tipo, ambito, categoria, cuenta, destino, monto, nota, origen, creado) VALUES (?,?,?,?,?,?,?,?,?,?,?)")
    .bind(m.id, m.fecha, m.tipo, m.ambito, m.categoria, m.cuenta, m.destino, m.monto, m.nota, m.origen, m.creado)));
  return filas;
}

// ---------------------------------------------------------------- saldos y resumen
async function saldos(env) {
  const base = Object.fromEntries(((await env.DB.prepare("SELECT cuenta, monto, t FROM cuentas_saldos").all()).results || []).map((x) => [x.cuenta, x]));
  const movs = (await env.DB.prepare("SELECT cuenta, destino, tipo, monto, creado FROM fin_movs WHERE anulado = 0").all()).results || [];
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
async function estadoMes(env, cfg, sal) {
  const mes = hoyCo().slice(0, 7), dia = Number(hoyCo().slice(8));
  const movs = (await env.DB.prepare("SELECT * FROM fin_movs WHERE anulado = 0 AND fecha LIKE ? ORDER BY fecha DESC, creado DESC").bind(mes + "%").all()).results || [];
  const gastoCat = (re) => movs.filter((m) => m.tipo === "GASTO" && re.test(sinT(m.categoria + " " + m.nota))).reduce((n, m) => n + (EN_USD(m.cuenta) ? 0 : m.monto), 0);
  const fijos = cfg.fijos.map((f) => { const pagado = Math.min(f.monto, gastoCat(new RegExp("\\b" + sinT(f.nombre).replace(/[^a-z0-9 ]/g, "") + "\\b")));
    return { ...f, pagado, falta: Math.max(0, f.monto - pagado), dias: f.dia ? f.dia - dia : null }; });
  const deudas = cfg.deudas.map((d) => { const pagado = movs.filter((m) => m.tipo === "GASTO" && m.categoria === "Deuda: " + d.nombre).reduce((n, m) => n + m.monto, 0);
    const total_pagado = 0; return { ...d, pagado_mes: pagado, falta_mes: Math.max(0, (d.cuota || 0) - pagado), dias: d.dia ? d.dia - dia : null, total_pagado }; });
  // Lo que ya se pagó de cada deuda desde que se anotó (para mostrar cuánto queda).
  for (const d of deudas) {
    const r = await env.DB.prepare("SELECT COALESCE(SUM(monto), 0) AS n FROM fin_movs WHERE anulado = 0 AND tipo = 'GASTO' AND categoria = ? AND fecha >= ?").bind("Deuda: " + d.nombre, d.desde || "2000-01-01").first();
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

// ---------------------------------------------------------------- Telegram (bot aparte)
async function tg(env, metodo, cuerpo, token) {
  token = token || await descifrar(env, await leer(env, "tg_token"));
  if (!token) return null;
  const r = await fetch("https://api.telegram.org/bot" + token + "/" + metodo, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(cuerpo) });
  return r.json().catch(() => null);
}
const BOTONES_CUENTA = (pre) => ({ inline_keyboard: [[{ text: "Nequi", callback_data: pre + "NEQUI" }, { text: "Bancolombia", callback_data: pre + "BANCOLOMBIA" }], [{ text: "Efectivo", callback_data: pre + "EFECTIVO" }, { text: "Binance", callback_data: pre + "BINANCE" }], [{ text: "Cancelar", callback_data: "x" }]] });
// Telegram deja máximo 64 letras por botón: se manda el primero y se deshace todo lo que se anotó junto con él.
const BOTON_DESHACER = (ids) => ({ inline_keyboard: [[{ text: "Deshacer", callback_data: "u:" + ids[0] }]] });
const AYUDA = "Escríbeme como hablas y lo anoto en tus cuentas:\n• gasolina 40 mil nequi\n• almuerzo 15 efectivo\n• me pagaron un remoto 60 mil nequi\n• cuota del carro 850 bancolombia\n• ahorré 100 mil de nequi\n• recargué heart 50 usd\n\nPalabras: «saldo» (resumen), «deshacer» (borra lo último), «ayuda».";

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
async function cajaServer(env) { try { const r = await env.DB.prepare("SELECT v FROM auto_config WHERE k = 'caja_server'").first(); return r ? JSON.parse(r.v) : null; } catch (_) { return null; } }

async function webhookTelegram(request, env) {
  const secreto = await leer(env, "tg_secreto");
  if (!secreto || !iguales(str(request.headers.get("X-Telegram-Bot-Api-Secret-Token")), secreto)) return new Response("no", { status: 403 });
  const u = await request.json().catch(() => ({}));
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
      if (/^FM-[a-z0-9-]+$/i.test(id)) await env.DB.prepare("UPDATE fin_movs SET anulado = 1 WHERE creado = (SELECT creado FROM fin_movs WHERE id = ?) AND origen = 'TELEGRAM'").bind(id).run();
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
  const enviar = (text, reply_markup) => tg(env, "sendMessage", { chat_id: chat, text, reply_markup });
  if (!texto) { await enviar("Por ahora entiendo solo texto. Las fotos de recibos y las notas de voz llegan con la IA (fase 2)."); return new Response("ok"); }
  const t = sinT(texto);
  if (/^\/?(start|ayuda|help)\b/.test(t)) { await enviar(AYUDA); return new Response("ok"); }
  if (/^\/?(saldo|resumen|cuentas|como voy)\b/.test(t)) {
    const cfg = await config(env), sal = await saldos(env);
    await enviar(textoSaldo(sal, await estadoMes(env, cfg, sal))); return new Response("ok");
  }
  if (/^\/?(deshacer|borrar lo ultimo)\b/.test(t)) {
    const ult = await env.DB.prepare("SELECT * FROM fin_movs WHERE anulado = 0 AND origen = 'TELEGRAM' ORDER BY creado DESC LIMIT 1").first();
    if (!ult) { await enviar("No hay nada tuyo de Telegram para deshacer."); return new Response("ok"); }
    await env.DB.prepare("UPDATE fin_movs SET anulado = 1 WHERE id = ?").bind(ult.id).run();
    await enviar("Deshecho: " + lineaMov(ult)); return new Response("ok");
  }
  const cfg = await config(env), r = interpretar(texto, cfg.deudas);
  if (!r.movs.length) { await enviar(r.dudas[0] || AYUDA); return new Response("ok"); }
  if (r.movs.some((m) => !m.cuenta)) {
    await poner(env, "tg_pend", { movs: r.movs, t: Date.now() });
    await enviar("Entendí: " + r.movs.map((m) => NOM_TIPO[m.tipo] + " " + m.categoria + " " + fmtMonto(m.monto, m.cuenta || "NEQUI")).join(" y ") + ".\n¿De qué cuenta?", BOTONES_CUENTA("c:"));
    return new Response("ok");
  }
  const otras = r.dudas.filter((d) => !/cuenta/.test(d));
  if (otras.length) { await enviar(otras[0]); return new Response("ok"); }
  try { const a = await anotarYResponder(env, r.movs, "TELEGRAM"); await enviar(a.texto, BOTON_DESHACER(a.filas.map((f) => f.id))); }
  catch (e) { await enviar("No pude anotarlo: " + e.message); }
  return new Response("ok");
}

// ---------------------------------------------------------------- rutas /fin/
// h = { json, esAdmin, ip, limitado, tasa, base } (base = dirección de este Worker, para el webhook)
export async function rutaFinanzas(request, env, url, h) {
  const p = url.pathname.replace(/\/+$/, "");
  if (!p.startsWith("/fin/")) return null;
  await preparar(env);
  if (p === "/fin/tg") return request.method === "POST" ? webhookTelegram(request, env) : new Response("ok");
  const { json } = h;
  if (!h.esAdmin()) { if (h.limitado("finadm:" + h.ip, 20, 600000)) return json({ success: false, error: "Demasiados intentos." }, 429); return json({ success: false, error: "No autorizado" }, 401); }
  const data = request.method === "POST" ? await request.json().catch(() => ({})) : {};
  const totp = await leer(env, "totp");

  // --- Código de Google Authenticator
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
  if (!await sesionValida(env, request)) return json({ success: false, error: "Escribe el código de Google Authenticator.", fin: "codigo" }, 423);

  if (p === "/fin/datos") {
    const cfg = await config(env), sal = await saldos(env), est = await estadoMes(env, cfg, sal);
    const desde = new Date(Date.now() - 100 * 86400000).toISOString().slice(0, 10);
    const movs = (await env.DB.prepare("SELECT * FROM fin_movs WHERE anulado = 0 AND fecha >= ? ORDER BY fecha DESC, creado DESC LIMIT 400").bind(desde).all()).results || [];
    const bot = await leer(env, "tg_bot");
    let tasa = 0; try { tasa = h.tasa ? Math.round(await h.tasa()) : 0; } catch (_) { /* sin dólar del día */ }
    return json({ success: true, config: cfg, saldos: sal, mes: { ...est, movs: undefined }, movs, tasa, cuentas: CUENTAS, categorias: CATEGORIAS,
      telegram: { bot: bot || "", unido: !!(await leer(env, "tg_chat")), codigo: bot && !(await leer(env, "tg_chat")) ? await leer(env, "tg_codigo") : "" } });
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
    const cfg = await config(env);
    return json({ success: true, ...interpretar(data.texto, cfg.deudas) });
  }
  if (p === "/fin/guardar" && request.method === "POST") {
    try { const r = await anotarYResponder(env, Array.isArray(data.movs) ? data.movs : [], "APP"); return json({ success: true, filas: r.filas, reparto: r.reparto, texto: r.texto }); }
    catch (e) { return json({ success: false, error: e.message }, 400); }
  }
  if (p === "/fin/anular" && request.method === "POST") {
    const r = await env.DB.prepare("UPDATE fin_movs SET anulado = 1 WHERE id = ? AND anulado = 0").bind(str(data.id)).run();
    return json({ success: !!r.meta.changes, error: r.meta.changes ? undefined : "Ya estaba borrado." }, r.meta.changes ? 200 : 404);
  }
  if (p === "/fin/reparto" && request.method === "POST") {
    const cfg = await config(env), sal = await saldos(env), est = await estadoMes(env, cfg, sal);
    return json({ success: true, ...repartir(num(data.monto), est, await cajaServer(env), !!data.negocio) });
  }
  if (p === "/fin/telegram" && request.method === "POST") {
    const token = str(data.token);
    if (!/^\d{6,12}:[A-Za-z0-9_-]{30,50}$/.test(token)) return json({ success: false, error: "Pega el token completo que te dio BotFather (números, dos puntos y letras)." }, 400);
    const yo = await tg(env, "getMe", {}, token);
    if (!yo || !yo.ok) return json({ success: false, error: "Telegram no aceptó ese token. Revísalo en BotFather." }, 400);
    const viejo = await leer(env, "tg_token");
    if (viejo && await descifrar(env, viejo) === token && await leer(env, "tg_chat")) return json({ success: true, bot: yo.result.username, unido: true });
    const secreto = azar(24), codigo = azar(8);
    const w = await tg(env, "setWebhook", { url: h.base + "/fin/tg", secret_token: secreto, allowed_updates: ["message", "callback_query"], drop_pending_updates: true }, token);
    if (!w || !w.ok) return json({ success: false, error: "No pude conectar el bot: " + ((w && w.description) || "sin respuesta") }, 502);
    await poner(env, "tg_token", await cifrar(env, token)); await poner(env, "tg_secreto", secreto); await poner(env, "tg_codigo", codigo); await poner(env, "tg_bot", yo.result.username);
    await quitar(env, "tg_chat", "tg_pend");
    return json({ success: true, bot: yo.result.username, codigo, unido: false });
  }
  if (p === "/fin/telegram/quitar" && request.method === "POST") {
    await tg(env, "deleteWebhook", {});
    await quitar(env, "tg_token", "tg_secreto", "tg_codigo", "tg_bot", "tg_chat", "tg_pend");
    return json({ success: true });
  }
  return json({ success: false, error: "No existe." }, 404);
}
