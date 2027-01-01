// Libro de cuentas en Google Sheets: escribe las ventas de las dos webs en dos pestañas que solo toca el robot.
// Apagado hasta que auto_config tenga 'hoja_id' (el libro) y 'hoja_desde' (desde cuándo se anota, en hora UTC).
// En las demás pestañas (ahí el dueño anota lo hecho a mano) solo agrega, en DATA - GASTOS PERSONALES, la plata que entra por la tienda y por las recargas del Server.
// No manda IMEI, PIN ni celulares.
// En WEB ZONA GSM las columnas L y M son COMISIÓN BOLD y COSTO TOTAL.
export const COL = ["FECHA", "PEDIDO", "CLIENTE", "TIPO", "SERVICIO", "ESTADO", "PAGADO", "COSTO", "VENTA", "GANANCIA", "AVISO", "COSTO USD", "VENTA USD", "DÓLAR"];
export const TIENDA = "WEB ZONA GSM", SERVER = "WEB SERVER", FILA1 = 4;
const s = (v, n = 120) => String(v ?? "").trim().slice(0, n), num = (v) => Number(v) || 0;
// Las hojas de cálculo guardan la fecha como un número de días; así no depende del idioma de la hoja.
export const dia = (f) => Math.round((Date.parse(f + "T00:00:00Z") - Date.UTC(1899, 11, 30)) / 86400000);
const utc = (f) => /[TZ]/.test(f) ? f : s(f).replace(" ", "T") + "Z";
const bogota = (iso) => new Date(Date.parse(iso) - 5 * 3600000).toISOString().slice(0, 10);
const ESTADO = (e) => ["EXITOSO", "RECHAZADO"].includes(e) ? e : "EN PROCESO";
// Si en la hoja ya dice PAGADO, se respeta: la web nunca lo devuelve a NO PAGADO.
const PAGO = (si, antes) => si || (antes && s(antes[6]).toUpperCase() === "PAGADO") ? "PAGADO" : "NO PAGADO";
const TIPO = { IMEI: "IMEI", SERVER: "Server", REMOTO: "Renta de tools", ARCHIVO: "Archivos" };

// Lo que Bold descuenta, visto en ventas reales (27/12/2026): Nequi, PSE y parecidos 3,59 % + $700; tarjeta 4,59 % + $700 + 2,2 % de retenciones.
// o = { precio, m: cómo pagó, t: lo que cobró Bold, u: lo que puso con saldo a favor (no pasa por Bold) }. Si el cliente pagó recargo, se descuenta de la comisión.
export function comisionBold(o) {
  if (!o || !o.m || /SALDO/i.test(o.m)) return 0;
  const parte = Math.max(0, num(o.precio) - num(o.u)), total = num(o.t) || parte;
  if (!total) return 0;
  const pct = /NEQUI|PSE|BANCOLOMBIA|QR|BRE|DAVIPLATA|LLAVE/i.test(o.m) ? 3.59 : 6.79;
  return Math.max(0, Math.round(total * pct / 100 + 700 - (total - parte)));
}
function cerrar(f, bold = 0) {
  const [, , , , , estado, , costo, venta] = f;
  f[9] = estado === "RECHAZADO" ? 0 - bold : venta - costo - bold; // Bold cobra aunque el pedido se rechace
  f[10] = estado === "EXITOSO" && venta > 0 && !costo ? "FALTA COSTO" : "";
  if (f[13] === "") f[12] = (estado === "RECHAZADO" ? 0 : costo) + bold; // tienda: L = comisión de Bold, M = costo total
  return f;
}
// La web guarda el día en hora UTC: lo vendido después de las 7 pm quedaba con la fecha de mañana. Si el dueño corrigió la fecha, manda la suya.
const fechaTienda = (m) => m.creado_en && utc(m.creado_en).slice(0, 10) === s(m.fecha, 10) ? bogota(utc(m.creado_en)) : s(m.fecha, 10);
export const filaTienda = (m, antes) => cerrar([dia(fechaTienda(m)), s(m.external_key).split(":").pop(), s(m.cliente, 60), m.origen === "NO REGISTRO" ? "No Registro" : m.origen === "E-SIM" ? "eSIM" : m.origen === "RENTA" ? "Renta de tools" : "Servicio",
  s(m.operador || m.detalle), ESTADO(m.estado), PAGO(m.pagado === "PAGADO", antes), Math.round(num(m.costo)) || (antes ? num(antes[7]) : 0), Math.round(num(m.venta)), 0, "", comisionBold(m.bold), 0, ""], comisionBold(m.bold));
// El dólar queda fijo el primer día que llega el pedido: los meses cerrados no cambian cuando sube o baja.
export const filaServer = (p, tasa, antes) => {
  const t = (antes && num(antes[13])) || num(tasa), usd = num(p.costo), costo = Math.round(usd * t) || (antes ? num(antes[7]) : 0);
  return cerrar([dia(bogota(p.fecha)), s(p.nro), s(p.cliente, 60), TIPO[p.tipo] || s(p.tipo), s(p.servicio), ESTADO(p.estado), "PAGADO", costo, Math.round(num(p.venta) * t), 0, "", usd, num(p.venta), t]);
};
// Lo que el dueño pidió con su propia cuenta del Server: el costo sale del pedido y la venta es la que él escribió, en pesos.
export const filaPropia = (p, tasa, antes) => {
  const t = (antes && num(antes[13])) || num(tasa), usd = num(p.costo), cop = Math.round(num(p.cop));
  const f = cerrar([dia(bogota(p.fecha)), s(p.nro), s(p.cliente, 60) || "Sin nombre", TIPO[p.tipo] || s(p.tipo), s(p.servicio), ESTADO(p.estado), PAGO(p.pagado, antes), Math.round(usd * t) || (antes ? num(antes[7]) : 0), cop, 0, "", usd, t ? Math.round(cop * 100 / t) / 100 : 0, t]);
  if (!cop && f[5] !== "RECHAZADO") f[10] = "FALTA VENTA";
  return f;
};
// Junta lo que ya estaba en la pestaña con lo nuevo. La llave es el número del pedido: nunca se repite.
export function juntar(viejas, nuevas, hacer, seConserva) {
  const antes = new Map(viejas.filter(f => f[1]).map(f => [String(f[1]), f])), out = new Map();
  for (const [k, f] of antes) if (seConserva(f)) out.set(k, f);
  for (const x of nuevas) { const k = x.external_key ? s(x.external_key).split(":").pop() : s(x.nro); if (k) out.set(k, hacer(x, antes.get(k))); }
  return [...out.values()].sort((a, b) => a[0] - b[0] || String(a[1]).localeCompare(String(b[1])));
}
// google = { leer(rango), escribir(rango, filas), limpiar(rango) }. RAW: un nombre que empiece por «=» queda como texto, no como fórmula.
async function pestana(google, hoja, nuevas, hacer, seConserva) {
  const fin = String.fromCharCode(64 + COL.length), viejas = (await google.leer(`'${hoja}'!A${FILA1}:${fin}`)) || [];
  if (!Array.isArray(nuevas) || (!nuevas.length && viejas.length)) throw new Error(hoja + ": la web no mandó datos; no se toca la hoja");
  const filas = juntar(viejas, nuevas, hacer, seConserva);
  if (JSON.stringify(filas) === JSON.stringify(viejas.map(f => COL.map((_, i) => f[i] ?? "")))) return { filas: filas.length, cambio: false };
  await google.escribir(`'${hoja}'!A${FILA1}:${fin}${FILA1 + filas.length - 1}`, filas);
  if (viejas.length > filas.length) await google.limpiar(`'${hoja}'!A${FILA1 + filas.length}:${fin}${FILA1 + viejas.length - 1}`);
  return { filas: filas.length, cambio: true };
}
// La plata de cada pedido pagado en la tienda entra sola a Gastos Personales, una vez por pedido y ya sin la comisión de Bold.
// `ya` son los pedidos anotados antes: si el dueño borra o corrige la fila, el robot no la vuelve a poner.
export const GASTOS = "DATA - GASTOS PERSONALES", G1 = 9, GFIN = 1489;
export function ingresosTienda(movs, ya, filas) {
  const enHoja = filas.map(f => s(f[7], 400)).join("\n"), out = [];
  for (const m of movs || []) {
    const nro = s(m.external_key).split(":").pop(), o = m.bold || {}, com = comisionBold(m.bold), monto = Math.round(num(m.venta) - num(o.u)) - com;
    if (!nro || m.pagado !== "PAGADO" || monto <= 0 || ya.includes(nro) || enHoja.includes(nro)) continue;
    // Bold: lo que confirmó Bold. Si no, la cuenta de la llave que está encendida (o.c).
    const cuenta = !o.b && /nequi/i.test(o.c || "") ? "Nequi" : "Bold";
    out.push({ nro, fila: [dia(fechaTienda(m)), "INGRESO", "Ganancias Negocio", "Pago web " + (s(m.cliente, 60) || "Sin nombre"), cuenta, monto, null, "zonagsm.site " + nro + " · " + s(m.operador || m.detalle, 60) + (com ? " · ya sin la comisión de Bold ($" + com + ")" : "")] });
  }
  return out;
}
// Las recargas de saldo aprobadas en el Server. Llave: la cuenta de la llave que ve el cliente; Bold: sin su comisión (o lo que el dueño anotó que llegó).
// Binance y cripto son dólares y los vouchers se cobran por fuera: el libro no tiene esa cuenta y no se anotan.
export function ingresosServer(server, ya, filas) {
  const enHoja = filas.map(f => s(f[7], 400)).join("\n"), out = [];
  for (const r of (server && server.recargas) || []) {
    const nro = s(r.nro), cop = Math.round(num(r.cop)), cuenta = r.metodo === "BOLD" ? "Bold" : r.metodo === "LLAVE" ? s(server.llave) : "";
    if (!nro || !r.ap || !cuenta || cop <= 0 || ya.includes(nro) || enHoja.includes(nro)) continue;
    const com = r.metodo !== "BOLD" ? 0 : num(r.neto) > 0 ? Math.max(0, cop - Math.round(num(r.neto))) : comisionBold({ precio: cop, m: r.m || "BOLD" });
    if (cop - com <= 0) continue;
    out.push({ nro, fila: [dia(bogota(r.ap)), "INGRESO", "Otros Ingresos", "Recarga Server " + (s(r.cliente, 60) || "Sin nombre"), cuenta, cop - com, null, "zonagsmserver.com " + nro + " · saldo de cliente, US$" + num(r.usd) + (com ? " · ya sin la comisión de Bold ($" + com + ")" : "")] });
  }
  return out;
}
export async function anotarIngresos(google, movs, ya, server) {
  // Sin nada nuevo no se lee la hoja de Google.
  if (!ingresosTienda(movs, ya, []).length && !ingresosServer(server, ya, []).length) return [];
  const filas = await google.leer(`'${GASTOS}'!A${G1}:H${GFIN}`), nuevos = [...ingresosTienda(movs, ya, filas), ...ingresosServer(server, ya, filas)], hechos = [];
  // La columna G (4x1000) es una fórmula del libro: null = Google no la toca.
  for (let i = 0; i < GFIN - G1 && hechos.length < nuevos.length; i++) {
    if ((filas[i] || []).some((v, j) => j !== 6 && v !== "" && v !== null && v !== undefined)) continue;
    const n = nuevos[hechos.length]; await google.escribir(`'${GASTOS}'!A${G1 + i}:H${G1 + i}`, [n.fila]); hechos.push(n.nro);
  }
  if (hechos.length < nuevos.length) throw new Error(GASTOS + ": no hay filas libres");
  return hechos;
}
export async function sincronizarHoja(google, { movs, server }) {
  // Cada pestaña va por su lado: si una falla, la otra se anota igual y el error se avisa al final.
  // Solo se leen los últimos 60 días de la tienda y 120 del Server: lo más viejo se queda guardado en la hoja.
  const hace = (d) => dia(bogota(new Date(((server && server.t) || Date.now()) - d * 86400000).toISOString()));
  const desde = hace(119), desdeT = hace(59);
  const [a, b] = await Promise.allSettled([pestana(google, TIENDA, movs, filaTienda, (f) => f[0] < desdeT),
    pestana(google, SERVER, server && server.pedidos && [...server.pedidos, ...(server.propios || []).map(p => ({ ...p, propio: true }))], (p, x) => (p.propio ? filaPropia : filaServer)(p, server.tasa, x), (f) => f[0] < desde)]);
  const mal = [a, b].filter(x => x.status === "rejected").map(x => x.reason.message);
  if (mal.length) throw new Error(mal.join(" | "));
  return { tienda: a.value, server: b.value };
}

// ---------- conexión con Google y turno de cada minuto ----------
const API = "https://sheets.googleapis.com/v4/spreadsheets/";
export function clienteGoogle(id, token, pedir = fetch) {
  const ir = async (ruta, op = {}) => {
    const r = await pedir(API + id + "/values/" + ruta, { ...op, headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" }, signal: AbortSignal.timeout(20000) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error("Google " + r.status + ": " + s(d.error && d.error.message, 160));
    return d;
  };
  const u = encodeURIComponent;
  return {
    leer: async (r) => (await ir(u(r) + "?valueRenderOption=UNFORMATTED_VALUE")).values || [],
    escribir: (r, values) => ir(u(r) + "?valueInputOption=RAW", { method: "PUT", body: JSON.stringify({ range: r, values }) }),
    limpiar: (r) => ir(u(r) + ":clear", { method: "POST", body: "{}" }),
  };
}
// Ventas desde el arranque. Antes de ese momento no hay nada que anotar.
export async function datosHoja(db, inicio, ahora = Date.now()) {
  const desde = new Date(Math.max(Date.parse(inicio), ahora - 60 * 86400000)).toISOString().slice(0, 19).replace("T", " ");
  const pago = (t) => `SELECT numero_orden n, precio, CASE WHEN bold_estado = 'APROBADO' THEN bold_metodo END m, CASE WHEN bold_estado = 'APROBADO' THEN bold_total END t, bold_estado = 'APROBADO' b, (SELECT -SUM(monto) FROM saldo_movs WHERE ref = numero_orden AND tipo = 'USO') u FROM ${t} WHERE fecha >= ?1`;
  const [m, x, b, l] = await db.batch([
    db.prepare("SELECT external_key, origen, fecha, creado_en, cliente, operador, detalle, costo, venta, estado, pagado FROM cuentas_movimientos WHERE external_key IS NOT NULL AND COALESCE(lote, '') = '' AND creado_en >= ? ORDER BY creado_en").bind(desde),
    db.prepare("SELECT v FROM auto_config WHERE k = 'server_pedidos'"),
    // El pedido puede ser de unos días antes de que se pagara y se anotara.
    db.prepare(["ordenes", "ordenes_esim", "ordenes_rentas"].map(pago).join(" UNION ALL ")).bind(new Date(Date.parse(utc(desde)) - 15 * 86400000).toISOString().slice(0, 10)),
    db.prepare("SELECT dato FROM metodos_pago WHERE activo = 1 AND nombre LIKE '%llave%' ORDER BY orden LIMIT 1")]);
  const llave = l.results[0] ? s(l.results[0].dato) : "", bold = new Map(b.results.map(o => [String(o.n), { ...o, c: llave }]));
  for (const v of m.results) v.bold = bold.get(s(v.external_key).split(":").pop());
  const server = x.results[0] ? JSON.parse(x.results[0].v) : null;
  if (server) server.pedidos = (server.pedidos || []).filter(p => Date.parse(p.fecha) >= Date.parse(inicio));
  if (server) server.recargas = (server.recargas || []).filter(r => Date.parse(r.fecha) >= Date.parse(inicio));
  // Un pedido propio de antes del arranque entra solo si el dueño le puso la venta.
  if (server) server.propios = (server.propios || []).filter(p => p.cop > 0 || Date.parse(p.fecha) >= Date.parse(inicio));
  return { movs: m.results, server };
}
export async function turnoHoja(env, acceso, ahora = Date.now(), pedir = fetch) {
  const c = {}; for (const r of (await env.DB.prepare("SELECT k, v FROM auto_config WHERE k IN ('hoja_id', 'hoja_desde', 'hoja_estado', 'hoja_plata')").all()).results) c[r.k] = r.v;
  if (!c.hoja_id || !c.hoja_desde || !(ahora >= Date.parse(c.hoja_desde))) return "apagado";
  let est = {}; try { est = JSON.parse(c.hoja_estado) || {}; } catch (_) { /* primera vez */ }
  let r, error = "";
  try {
    const google = clienteGoogle(c.hoja_id, await acceso(), pedir);
    const datos = await datosHoja(env.DB, c.hoja_desde, ahora);
    r = await sincronizarHoja(google, datos);
    let ya = []; try { ya = JSON.parse(c.hoja_plata) || []; } catch (_) { /* primera vez */ }
    const nuevos = await anotarIngresos(google, datos.movs, ya, datos.server);
    if (nuevos.length) await env.DB.prepare("INSERT OR REPLACE INTO auto_config (k, v) VALUES ('hoja_plata', ?)").bind(JSON.stringify([...ya, ...nuevos].slice(-3000))).run();
    if (r.tienda.cambio || r.server.cambio || ahora - (est.sello || 0) > 9 * 60000) {
      await google.escribir("'RESUMEN WEBS'!H3:H3", [["Robot al día: " + new Date(ahora - 5 * 3600000).toISOString().slice(0, 16).replace("T", " ")]]);
      est.sello = ahora;
    }
  } catch (e) { error = s(e.message, 300); }
  // Solo guarda cuando algo cambia, para no gastar escrituras cada minuto.
  if (est.sello === ahora || error !== (est.error || "")) await env.DB.prepare("INSERT OR REPLACE INTO auto_config (k, v) VALUES ('hoja_estado', ?)").bind(JSON.stringify({ sello: est.sello || 0, error, t: ahora })).run();
  if (error) throw new Error("hoja: " + error);
  return r;
}
