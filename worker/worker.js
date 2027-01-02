// Zona GSM — Worker v4.3 (seguro)
//
// v4.3:
//  - Gestor de APIs (get_apis, api_renta): el dueño ve los proveedores conectados y elige qué servicio de HeartUnlocks compra cada renta,
//    o la deja manual. El precio de venta no cambia.
//
// v4.2:
//  - Socios inversionistas: entran con un pase de zonagsmserver.com, con permisos limitados, tope diario e historial.
//
// v4.2:
//  - Se quitó todo el código de Wompi (cuenta cerrada). El pago en línea es solo con Bold.
//
// v4.1:
//  - Al prender o apagar Bold se avisa a la app Admin (push "admin_bold", sin sonido) para que se vea igual al instante.
//
// v4.0:
//  - Botón de Bold: get_bold y bold_activo (admin). Apagado = pago con comprobante y aprobación del admin; encendido = cobra
//    con Bold y el pedido sale solo. Los pagos de Bold que ya estaban en curso se confirman igual.
//
// v3.9:
//  - El aviso de pedido nuevo a la app Admin trae celular, IMEI, link del comprobante, proveedor y si espera aprobación,
//    para la pantalla completa con «Pedir» (auto_enviar) y «Rechazar» (update_*_status RECHAZADO, que avisa al cliente).
import { WorkerEntrypoint } from "cloudflare:workers";
import { rutaFinanzas, finPermitido, avisosFinanzas, prepararExcel } from "./finanzas.js";
import { turnoHoja } from "./hoja-google.js";
// Variables necesarias en Cloudflare (Settings > Variables and Secrets):
//   ADMIN_TOKEN (secreto)  TELEGRAM_BOT_TOKEN (secreto)  TELEGRAM_CHAT_ID
//   IMGBB_API_KEY (secreto)  GEMINI_API_KEY / NVIDIA_API_KEY / GROQ_API_KEY (secretos, opcionales: IA de Cuentas)
//   FCM_SERVICE_ACCOUNT (secreto, opcional: JSON de la cuenta de servicio de Firebase para avisos push)
//   ALLOWED_ORIGINS (opcional, separados por coma)  |  Binding D1: DB
//   Pagos con Bold (opcionales; sin ellos todo sigue como antes):
//     BOLD_MODO = "pruebas" o "produccion"
//     BOLD_LLAVE_IDENTIDAD (llave de identidad del Botón de pagos, del mismo modo)
//     BOLD_LLAVE_SECRETA (secreto: llave secreta del mismo modo; valida los avisos del webhook)
//     BOLD_CELULARES_PRUEBA (solo en modo pruebas: celulares que pueden pagar con Bold, separados por coma)
//   Webhook de Bold (Panel de Bold > Integraciones > Webhooks): https://<este worker>/bold/webhook
//
// v3.8:
//  - eSIM: el inventario va primero también en el fiado, al marcar «Pagado» y con «Enviar al proveedor». Antes solo lo miraba
//    el pago por Bold, y un fiado de eSIM Claro se compró en Punto Digital con una Claro en inventario (ESIM-OAAG).
//
// v3.6:
//  - Cada renta también se pone ONLINE u OFFLINE una por una (off_RENT_<nombre>: 1 = apagada, 0 = encendida). Las que no van por la
//    API (no están en rent_api.tools) son manuales y no siguen el modo; rentas_modo borra los cambios hechos a mano de las que cubre.
//  - Rentas: «dato» guarda lo que pide el proveedor (usuario de Smart Tool, ID y clave de UltraViewer).
//
// v3.5:
//  - Rentas (rentas_modo): AUTO sigue a la API de HeartUnlocks (zona-gsm-server deja su estado en rent_api cada 5 minutos) y
//    apaga solo las herramientas que dependen de ella; ONLINE las deja abiertas aunque la API falle; OFFLINE las cierra todas.
//
// v3.4:
//  - El admin pone cada No Registro y cada eSIM ONLINE u OFFLINE (servicio_online; se guarda en auto_config como off_ORD_TIGO).
//    OFFLINE no recibe pedidos nuevos ni desde la app. Los pedidos que ya existen siguen igual.
//
// v3.3:
//  - Pedidos automáticos: al confirmarse el pago de Bold (o fiado dentro del cupo, o visto bueno del admin) el pedido
//    entra en auto_pedidos y el Worker zona-gsm-server lo compra y lo entrega (No Registro y eSIM: Punto Digital;
//    rentas: HeartUnlocks). El cliente ve "En Proceso"; la falta de saldo y los problemas los ve solo el admin.
//  - Precios: si el proveedor sube un costo, el precio sube solo (get_precios lo muestra en la web); si baja, se queda igual.
//  - Admin: get_auto, auto_enviar y auto_config. "Interno" es la puerta privada de zona-gsm-server (no sale a internet).
//
// v3.2:
//  - Medición de publicidad: cada cliente y cada pedido guardan "fuente" (de qué anuncio o link llegó, ej. fb-imei).
//    Sale en los avisos de Telegram y en get_fuentes (admin): clientes, pedidos, pagados y ventas por fuente.
//
// v3.1:
//  - Precios por cómo paga el cliente (tabla DESCUENTOS). Cliente normal: precio completo y solo paga en línea.
//    Cliente de confianza (lo marca el admin: "pago_despues"): -5 % pagando ahora, o envía el pedido y paga
//    después a precio completo. VIP: -7 % pagando ahora; si además es de confianza, pagar después con -5 %.
//  - VIP automático al completar VIP_META servicios pagados (cuentan los de antes). Si el admin le quita el VIP,
//    no se le vuelve a dar solo (vip_bloqueado). Avisa al cliente (push "vip") y al admin.
//  - get_pagos_config con pin + celular devuelve los descuentos del cliente, su progreso al VIP y si puede pagar después.
//  - Admin: toggle_pago_despues; get_clients trae "servicios" (completados y pagados) de cada cliente.
//
// v3.0:
//  - Pagos con Bold: el cliente paga en la pantalla de Bold (Nequi, PSE, Bancolombia, tarjeta) y el pago
//    se confirma solo (webhook firmado + consulta directa a Bold). Nadie puede marcar "Pagado" desde afuera:
//    los pedidos que llegan con captura quedan "No Pagado" hasta que el admin lo revise.
//  - eSIM automática: inventario de eSIM (QR + número) que el admin carga; al confirmarse el pago de una
//    eSIM (cantidad 1) se entrega sola. Si no hay, queda pagada y el admin la entrega como siempre.
//  - Pedidos esperando pago de Bold no aparecen en Admin ni en Cuentas hasta que se pagan.
//
// v2.12:
//  - IA de Cuentas: reglas exactas para las órdenes cortas (lo primero es el cliente, costo/venta, estado, pago)
//    con 5 ejemplos.
//
// v2.11:
//  - IA de Cuentas: Gemini sin esquema estricto (dejaba vacíos cliente/detalle); el Worker acomoda datos mal
//    ubicados y si una acción de crear llega incompleta se la pide a otro modelo.
//
// v2.10:
//  - "Probar" elige el mejor modelo que responda en menos de 12 s (antes podía quedar uno lento).
//
// v2.9:
//  - IA de Cuentas: NVIDIA y Groq eligen modelos de la lista que tengan activa (ya no una lista fija);
//    Gemini incluye los flash-lite. "Probar" prueba hasta 8 modelos por IA a la vez y deja de primero el mejor.
//
// v2.8:
//  - IA de Cuentas: cada IA prueba varios modelos y recuerda en la base (tabla ia_estado) cuál respondió;
//    Gemini piensa poco para responder rápido; NVIDIA usa Kimi K2 / Qwen3 / gpt-oss. "Probar" revisa las 3 a la vez.
//
// v2.7:
//  - Asistente de Cuentas: dice por qué falló cada IA cuando responde un respaldo (avisos) y acción
//    probar_ia (botón "Probar" del chat) que revisa Gemini, NVIDIA y Groq.
//
// v2.6:
//  - Asistente de Cuentas: elige solo el modelo de Gemini que Google tenga activo (los 2.5 se retiraron)
//    y si Gemini falla usa NVIDIA y luego Groq. Se quitó ai_cuenta_cmd (la IA vieja, sin uso).
//
// v2.5:
//  - Cuentas: asistente IA (asistente_cuentas) con Gemini gratis; devuelve acciones que la página
//    muestra para confirmar. Respaldo opcional: binding "AI" de Workers AI (Llama 3.3 70B).
//  - reset_cuentas: deja Cuentas vacía con solo los pedidos de Admin/app. Filas en orden de llegada.
//
// v2.4:
//  - Página de Cuentas nueva (estilo Excel): todas las hojas se guardan en la base (tabla cuentas_registros,
//    se crea sola) y cuentas_movimientos gana columnas proveedor, pagado_prov, cantidad, metodo y lote.
//    Acciones nuevas: add_cuenta_movimiento, patch_cuenta_movimiento, save_cuenta_registro,
//    delete_cuenta_registro, import_cuentas y delete_cuentas_lote (deshacer una importación).
//
// v2.3:
//  - App Zona GSM Admin: recibe un aviso push (con sonido y vibración) cada vez que entra un pedido.
//    Acciones de admin nuevas: register_admin_push / unregister_admin_push / test_admin_push.
//
// v2.2:
//  - Avisos push a la app (Firebase) cuando el admin cambia estado, pago o entrega un pedido:
//    llegan aunque la app esté cerrada. Acciones nuevas: register_push / unregister_push (app)
//    y notify_debt (admin: avisa al cliente su saldo pendiente).
//
// v2.1:
//  - get_client_orders / get_client_esim_orders / get_client_rental_orders devuelven también
//    "cliente" { nombre, is_vip } para que la app y la web se actualicen en vivo (VIP).
//  - ImgBB: hasta 3 intentos si responde 5xx o algo que no es JSON.
//  - Entregar eSIM: si ImgBB sigue fallando, la entrega se guarda igual con el QR dentro de la
//    base de datos (data URL), en vez de dar error 503.

const SERVICES = {
  ORD:  { table: "ordenes",         origen: "NO REGISTRO", op: o => o.operador || "No Registro",
          det: o => (o.numero_orden || "") + (o.imei ? " · IMEI: " + o.imei : "") },
  ESIM: { table: "ordenes_esim",    origen: "E-SIM",       op: o => o.operador || "E-SIM",
          det: o => [o.numero_orden, "Cant: " + (o.cantidad || 1)].concat(o.numero_esim ? ["N°: " + o.numero_esim] : []).join(" · ") },
  RENT: { table: "ordenes_rentas",  origen: "RENTA",       op: o => o.tool || "Renta Tool",
          det: o => [o.numero_orden].concat(o.duracion ? [o.duracion] : [], ["Cant: " + (o.cantidad || 1)]).join(" · ") },
};

const ADMIN_ACTIONS = {
  update_status: ["ORD", "status"], update_esim_status: ["ESIM", "status"], update_rental_status: ["RENT", "status"],
  update_payment: ["ORD", "payment"], update_esim_payment: ["ESIM", "payment"], update_rental_payment: ["RENT", "payment"],
  delete_order: ["ORD", "delete"], delete_esim_order: ["ESIM", "delete"], delete_rental_order: ["RENT", "delete"],
  deliver_esim: ["ESIM", "deliver"], deliver_rental: ["RENT", "deliver"],
};

const CREATE_ACTIONS = { create_order: "ORD", create_esim_order: "ESIM", create_rental_order: "RENT" };

// ---------- LISTA DE PRECIOS (la única que cuenta; el navegador ya no decide el precio) ----------
// Para cambiar un precio: edítalo aquí Y en la página correspondiente (solo para que se vea igual).
const PRECIOS_REGISTRO = {          // COP por equipo. null = offline
  "TIGO": 25000,
  "CLARO": 15000,                    // IMEI + línea SIM
  "CLARO_LINEA": 45000,              // CLARO con línea desactivada (sin línea SIM)
  "VIRGIN": 30000,
  "WOM": 45000,
  "MOVISTAR": 15000,
  "MOVIL EXITO": 35000,
  "ETB": null,
};
const PRECIOS_ESIM = {              // COP por unidad. null = offline
  "CHIP A ESIM": 60000,              // pasa la línea que ya tiene (chip físico) a eSIM. Pide datos del titular (CHIP_DATOS)
  "CLARO": 28000,
  "TIGO": 30000,
  "WOM": 35000,
  "MOVISTAR": null,
};
const RENTA_MARGEN_USD = 2.50;
const RENTA_TASA_RESPALDO = 3592.03;   // COP por USD si no se puede consultar la tasa del día
const TOOLS_RENTA = {               // nombre: [USD base, duración]. USD base 0 = offline
  "TSM TOOL": [0.40, "5 hrs"], "CHIMERA TOOL": [0, ""], "SIGMA PLUS": [2.10, "6 hrs"], "UNLOCKTOOL": [0.20, "6 hrs"],
  "PANDORA": [0, ""], "INLOOK GUARD": [1.60, "6 hrs"], "NEUTRAL GSM": [1.00, "6 hrs"], "ANDROID MULTITOOL": [0.20, "2 hrs"],
  "ANDROID WIN TOOL": [1.50, "40 hrs"], "DFT PRO": [1.20, "48 hrs"], "360 TOOL": [0.20, "6 hrs"], "ANONYSHU TOOL": [1.00, "10 hrs"],
  "APIZU TOOL": [1.60, "4 hrs"], "ARAB FRP": [0.80, "3 hrs"], "CELLTOOL": [1.50, "10 hrs"], "CERBERUS TOOL PRO": [1.20, "6 hrs"],
  "CF TOOLS": [0.30, "10 hrs"], "EFT PRO": [1.80, "5 hrs"], "EGSM TOOL": [4.80, "24 hrs"], "GALAXY MULTI TOOL": [0.20, "2 hrs"],
  "GRIFFIN UNLOCKER": [1.00, "6 hrs"], "HS-PRO TOOL": [3.30, "6 hrs"], "HYDRA TOOL": [0.40, "12 hrs"], "INFINITY": [0, ""],
  "KG KILLER": [0.25, "4 hrs"], "MDM FIX TOOL": [1.00, "1 hr"], "MOTO KING PRO": [4.00, "24 hrs"], "MRT KEY": [0.50, "24 hrs"],
  "MST TOOL": [0.70, "6 hrs"], "NICE UNLOCKER PRO": [0, ""], "OCTOPLUS": [5.20, "24 hrs"], "PURE UNLOCKER": [0, ""],
  "RTC TOOL": [1.20, "6 hrs"], "SMARTTOOL": [2.10, "10 hrs"], "TFM TOOL": [0.30, "5 hrs"], "TMT PRO TOOL": [0.30, "4 hrs"],
  "TRTOOLS PRO": [2.20, "24 hrs"], "UAT PRO": [0.70, "2 hrs"],
};
// Descuentos (%) según el tipo de cliente y cómo paga.
//   ahora   = paga de una vez (en línea con Bold)
//   despues = envía el pedido sin pagar y paga luego (solo clientes de confianza; o todos si Bold está apagado)
const DESCUENTOS = {
  ceo:       { ahora: 0, despues: 0 },   // CEO paga el precio del proveedor (preciosCeo); sin descuentos encima
  vip:       { ahora: 7, despues: 5 },
  confianza: { ahora: 5, despues: 0 },
  normal:    { ahora: 0, despues: 0 },
};
// «Convertir chip a eSIM»: lo que Punto Digital pide del titular, en el orden en que va en «dato» (separado por « | »).
const CHIP_DATOS = ["Cédula del titular", "Nombre completo", "Fecha de expedición de la cédula", "Número de la línea"];
// Revisa los datos del titular. Devuelve el texto para guardar o { error }.
function datosChip(v) {
  const d = String(v || "").split("|").map(x => x.replace(/\s+/g, " ").trim().slice(0, 80));
  if (d.length !== 4 || d.some(x => !x)) return { error: "Faltan datos del titular de la línea." };
  const [cc, nom, fecha, linea] = d, cel = linea.replace(/\D/g, "");
  if (!/^\d{5,12}$/.test(cc.replace(/\D/g, ""))) return { error: "La cédula del titular no es válida." };
  if (nom.split(" ").length < 2) return { error: "Escribe el nombre completo del titular (nombre y apellido)." };
  if (!/^\d{1,2}\/\d{1,2}\/\d{4}$/.test(fecha)) return { error: "La fecha de expedición va así: día/mes/año." };
  if (!/^3\d{9}$/.test(cel)) return { error: "El número de la línea debe tener 10 dígitos y empezar por 3." };
  return { dato: [cc.replace(/\D/g, ""), nom, fecha, cel].join(" | ") };
}
const VIP_META = 10;   // servicios completados y pagados para pasar a VIP solo
const MAX_CANTIDAD = 50;
const esVipCli = (c) => !!c && Number(c.is_vip) === 1;
const esConfianza = (c) => !!c && Number(c.pago_despues) === 1;
const esCeoCli = (c) => !!c && Number(c.is_ceo) === 1;
const nivelCliente = (c) => esCeoCli(c) ? "ceo" : esVipCli(c) ? "vip" : esConfianza(c) ? "confianza" : "normal";

// Columnas nuevas de clientes (v3.1). Se crean solas la primera vez.
let clientesListos = false;
async function prepararClientes(env) {
  if (clientesListos) return;
  for (const col of ["pago_despues INTEGER DEFAULT 0", "vip_bloqueado INTEGER DEFAULT 0", "vip_desde TEXT", "is_ceo INTEGER DEFAULT 0"]) {
    try { await env.DB.prepare("ALTER TABLE clientes ADD COLUMN " + col).run(); } catch (_) { /* ya existe */ }
  }
  // v3.2: de dónde llegó cada cliente y cada pedido (publicidad)
  for (const t of ["clientes", "ordenes", "ordenes_esim", "ordenes_rentas"]) {
    try { await env.DB.prepare("ALTER TABLE " + t + " ADD COLUMN fuente TEXT").run(); } catch (_) { /* ya existe */ }
  }
  try { await env.DB.prepare("ALTER TABLE ordenes_rentas ADD COLUMN dato TEXT").run(); } catch (_) { /* ya existe */ }
  clientesListos = true;
}
let tasaMemoria = { rate: 0, t: 0 };

// Tasa USD→COP del día (misma fuente que usaba la página), guardada 6 h.
async function tasaUsdCop() {
  if (tasaMemoria.rate > 1000 && Date.now() - tasaMemoria.t < 6 * 3600000) return tasaMemoria.rate;
  try {
    const r = await fetch("https://open.er-api.com/v6/latest/USD", { cf: { cacheTtl: 21600, cacheEverything: true } });
    const d = await r.json();
    const rate = Number(d && d.rates && d.rates.COP);
    if (rate > 1000) { tasaMemoria = { rate, t: Date.now() }; return rate; }
  } catch (_) {}
  return tasaMemoria.rate > 1000 ? tasaMemoria.rate : RENTA_TASA_RESPALDO;
}

const sinTildes = (v) => String(v == null ? "" : v).normalize("NFD").replace(/[̀-ͯ]/g, "").toUpperCase().trim();
const redondear100 = (n) => Math.round(n / 100) * 100;

// Aplica un descuento (%) y redondea a la centena. Sin descuento deja el precio igual.
const conDescuento = (n, pct) => pct > 0 ? redondear100(n * (100 - pct) / 100) : n;

// Lo que se suma al precio de la lista de arriba: { ORD: {nombre: COP}, ESIM: {nombre: COP}, RENT: {nombre: USD} }
//   - Alzas del proveedor (costo_<sección>_<nombre>): si sube un costo, el precio sube solo; nunca baja.
//   - Precio que puso el dueño en el admin (venta_<sección>_<nombre> = { cop, alza }): manda ese precio. Si el proveedor sube
//     después de fijarlo (más que el alza guardada), la diferencia se suma igual, para no vender a pérdida.
// conProveedor = false deja solo el precio del dueño, sin alzas (lo usa la tolerancia de la app con precios viejos).
async function alzas(env, conProveedor = true) {
  const r = { ORD: {}, ESIM: {}, RENT: {} }, prov = { ORD: {}, ESIM: {}, RENT: {} }, ventas = {};
  await prepararAuto(env);
  for (const x of (await env.DB.prepare("SELECT k, v FROM auto_config WHERE k LIKE 'costo\\_%' ESCAPE '\\' OR k LIKE 'venta\\_%' ESCAPE '\\'").all()).results || []) {
    const m = /^(costo|venta)_(ORD|ESIM|RENT)_(.+)$/.exec(x.k);
    if (!m) continue;
    const a = JSON.parse(x.v);
    if (m[1] === "venta") { ventas[m[2] + ":" + m[3]] = a; continue; }
    const n = Number(m[2] === "RENT" ? a.usd : a.cop);
    if (n > 0) prov[m[2]][m[3]] = n;
  }
  let rate = 0;
  for (const pref of ["ORD", "ESIM", "RENT"]) {
    const lista = pref === "ORD" ? PRECIOS_REGISTRO : pref === "ESIM" ? PRECIOS_ESIM : TOOLS_RENTA;
    const nombres = new Set([...Object.keys(prov[pref]), ...Object.keys(ventas).filter(k => k.startsWith(pref + ":")).map(k => k.slice(pref.length + 1))]);
    for (const n of nombres) {
      const v = ventas[pref + ":" + n], p = prov[pref][n] || 0;
      if (!v) { if (conProveedor && p) r[pref][n] = p; continue; }
      const extra = conProveedor ? Math.max(0, p - (Number(v.alza) || 0)) : 0;
      if (pref === "RENT") {
        if (!lista[n] || !lista[n][0]) continue;
        rate = rate || await tasaUsdCop();
        r.RENT[n] = Number((v.cop / rate - lista[n][0] - RENTA_MARGEN_USD + extra).toFixed(2));
      } else if (lista[n]) r[pref][n] = v.cop - lista[n] + extra;
    }
  }
  return r;
}
// Precio de venta del dueño: { "ORD:TIGO": 26000 }. Se ve en el admin para marcar los que puso a mano.
async function ventasDueno(env) {
  await prepararAuto(env);
  return Object.fromEntries(((await env.DB.prepare("SELECT k, v FROM auto_config WHERE k LIKE 'venta\\_%' ESCAPE '\\'").all()).results || []).map(x => [x.k.slice(6).replace("_", ":"), JSON.parse(x.v).cop]));
}
// Servicios OFFLINE (los que puso el admin y las rentas sin API): { ORD: ["TIGO"], ESIM: ["CLARO"] }. CLARO incluye la línea desactivada.
const conPrecio = (l) => Object.keys(l).filter(n => l[n] && n !== "CLARO_LINEA");
async function apagados(env) {
  await prepararAuto(env);
  const l = new Map(((await env.DB.prepare("SELECT k, v FROM auto_config WHERE (k >= 'off_' AND k < 'off`') OR k IN ('rent_modo', 'rent_api')").all()).results || []).map(x => [x.k, x.v]));
  const modo = l.get("rent_modo") || "AUTO", api = JSON.parse(l.get("rent_api") || "null"), tools = Object.keys(TOOLS_RENTA).filter(n => TOOLS_RENTA[n][0]);
  const manual = tools.filter(n => !api || !api.tools.includes(n)), cerradas = modo === "OFFLINE" || (modo === "AUTO" && !!api && api.caido);
  const off = (n) => l.has("off_RENT_" + n) ? l.get("off_RENT_" + n) === "1" : cerradas && !manual.includes(n);
  return { rentas: { modo, api: api && { caido: api.caido, t: api.t }, tools, manual, fijas: tools.filter(n => !manual.includes(n) && l.has("off_RENT_" + n)) }, RENT: tools.filter(off), ORD: conPrecio(PRECIOS_REGISTRO).filter(n => l.has("off_ORD_" + n)), ESIM: conPrecio(PRECIOS_ESIM).filter(n => l.has("off_ESIM_" + n)) };
}
// Precio normal de una renta en pesos.
const calcularRenta = (n, sube, rate) => redondear100(Number((TOOLS_RENTA[n][0] + (sube[n] || 0) + RENTA_MARGEN_USD).toFixed(2)) * rate);
// Lo que compra cada renta: lo de siempre (apis.base) más los cambios del dueño (api_RENT_<herramienta>). Igual que rentasDe en zona-gsm-server.
async function mapaApis(env) {
  await prepararAuto(env);
  const cfg = Object.fromEntries(((await env.DB.prepare("SELECT k, v FROM auto_config WHERE k = 'apis' OR k LIKE 'activo%' OR k LIKE 'api_RENT%'").all()).results || []).map(x => [x.k, x.v]));
  const apis = JSON.parse(cfg.apis || "null"), rentas = { ...(apis ? apis.base : {}) };
  for (const k in cfg) if (k.startsWith("api_RENT_")) { const n = k.slice(9); if (cfg[k] === "MANUAL") delete rentas[n]; else rentas[n] = cfg[k]; }
  return { apis, cfg, rentas };
}
// Devuelve { precio, duracion? } calculado en el servidor, o { error }. pct = descuento en %.
async function calcularPrecio(env, pref, data, pct, cantidad, conAlza = true) {
  const sube = (await alzas(env, conAlza))[pref];
  if (pref === "ORD") {
    let op = sinTildes(data.operador).replace(/^NO REGISTRO\s+/, "");
    if (op === "EXITO") op = "MOVIL EXITO";
    if (op === "CLARO" && !String(data.simLine || "").trim()) op = "CLARO_LINEA";
    if (!(op in PRECIOS_REGISTRO)) return { error: "Servicio no reconocido." };
    const base = PRECIOS_REGISTRO[op];
    if (!base || (await apagados(env)).ORD.includes(op === "CLARO_LINEA" ? "CLARO" : op)) return { error: "Este servicio está offline por ahora. Intenta más tarde." };
    return { precio: conDescuento(base + (sube[op] || 0), pct), alza: !!sube[op] };
  }
  if (pref === "ESIM") {
    const op = sinTildes(data.operador).replace(/^E-?SIM\s+/, "");
    if (!(op in PRECIOS_ESIM)) return { error: "Operador no reconocido." };
    const unit = PRECIOS_ESIM[op];
    if (!unit || (await apagados(env)).ESIM.includes(op)) return { error: "Esta eSIM está offline por ahora. Intenta más tarde." };
    return { precio: conDescuento((unit + (sube[op] || 0)) * cantidad, pct), alza: !!sube[op] };
  }
  const nombre = sinTildes(data.tool);
  const t = TOOLS_RENTA[nombre];
  if (!t) return { error: "Herramienta no reconocida." };
  if (!t[0] || (await apagados(env)).RENT.includes(nombre)) return { error: "Esta renta está offline por ahora. Intenta más tarde." };
  let unit = calcularRenta(nombre, sube, await tasaUsdCop());
  unit = conDescuento(unit, pct);
  return { precio: unit * cantidad, duracion: t[1], alza: !!sube[nombre] };
}
// Membresía CEO (la pone solo el dueño): paga lo que cobra el proveedor ese día × el dólar del día, redondeado hacia arriba
// a los $100. Nunca más que el precio normal. Si de un servicio no se sabe el costo, paga el precio VIP (nunca a pérdida).
// CLARO con línea desactivada no tiene costo de API: va a precio VIP. Devuelve COP por unidad: { ORD: {TIGO: 7600}, ESIM: {...}, RENT: {...} }
async function preciosCeo(env) {
  return cadaPrecio(await normalYCosto(env), (x) => x.costo > 0 ? Math.min(arriba100(x.costo), x.normal) : conDescuento(x.normal, DESCUENTOS.vip.ahora));
}
const arriba100 = (n) => Math.ceil(Math.round(n * 100) / 10000) * 100;
const cadaPrecio = (l, f) => Object.fromEntries(Object.entries(l).map(([p, m]) => [p, Object.fromEntries(Object.entries(m).map(([n, x]) => [n, f(x)]))]));
// Precio normal y costo del proveedor en COP por unidad: { ORD: { TIGO: { normal, costo } }, ESIM, RENT }. costo 0 = no se sabe.
async function normalYCosto(env) {
  const [{ apis, rentas }, rate, sube, off] = await Promise.all([mapaApis(env), tasaUsdCop(), alzas(env), apagados(env)]);
  const r = { ORD: {}, ESIM: {}, RENT: {} }, cop = (x) => x && x.costo > 0 && rate ? x.costo * rate : 0;
  const costo = (l, n) => cop(((apis && apis[l]) || []).find(v => v.n === n));
  for (const [n, base] of Object.entries(PRECIOS_REGISTRO)) if (base) r.ORD[n] = { normal: base + (sube.ORD[n] || 0), costo: n === "CLARO_LINEA" ? 0 : costo("ORD", n) };
  for (const [n, base] of Object.entries(PRECIOS_ESIM)) if (base) r.ESIM[n] = { normal: base + (sube.ESIM[n] || 0), costo: costo("ESIM", n) };
  for (const n of Object.keys(TOOLS_RENTA)) {
    if (!TOOLS_RENTA[n][0] || off.RENT.includes(n)) continue;
    const sid = rentas[n];
    r.RENT[n] = { normal: calcularRenta(n, sube.RENT, rate), costo: cop(sid && apis && (apis.servicios || []).find(v => String(v.sid) === String(sid))) };
  }
  return r;
}
// ---------- Descuento del dueño: rebaja pct % de la GANANCIA, nunca del costo ----------
// Redondea hacia arriba a los $100, así nunca queda por debajo del costo. Sin costo conocido no hay rebaja.
const conPromo = ({ normal, costo }, pct) => costo > 0 && normal > costo ? Math.min(normal, arriba100(costo + (normal - costo) * (100 - pct) / 100)) : normal;
async function promoPct(env) {
  await prepararAuto(env);
  const x = await env.DB.prepare("SELECT v FROM auto_config WHERE k = 'promo'").first(), p = Math.trunc(Number(x && x.v) || 0);
  return p >= 1 && p <= 100 ? p : 0;
}
// Solo los servicios que de verdad bajan: { ORD: { TIGO: 20000 }, ESIM, RENT } en COP por unidad, o null si no hay descuento.
async function rebajas(env) {
  const pct = await promoPct(env);
  if (!pct) return null;
  return Object.fromEntries(Object.entries(await normalYCosto(env)).map(([p, m]) => [p, Object.fromEntries(Object.entries(m).map(([n, x]) => [n, conPromo(x, pct), x.normal]).filter(([, a, b]) => a < b).map(([n, a]) => [n, a]))]));
}
// ---------- Aviso con imagen al entrar. Se guarda solo el último; el número cambia con cada imagen ----------
let avisoListo = false;
async function prepararAviso(env) {
  if (avisoListo) return;
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS aviso_web (id INTEGER PRIMARY KEY AUTOINCREMENT, img TEXT NOT NULL, activo INTEGER NOT NULL DEFAULT 1, creado TEXT NOT NULL)").run();
  avisoListo = true;
}
async function avisoDe(env) {
  await prepararAviso(env);
  return await env.DB.prepare("SELECT id, activo FROM aviso_web ORDER BY id DESC LIMIT 1").first() || { id: 0, activo: 0 };
}
const avisoActivo = async (env) => { const a = await avisoDe(env); return a.activo ? a.id : 0; };
// La llave del servicio de un pedido, igual que en preciosCeo.
function claveServicio(pref, data) {
  if (pref === "ORD") {
    let op = sinTildes(data.operador).replace(/^NO REGISTRO\s+/, "");
    if (op === "EXITO") op = "MOVIL EXITO";
    if (op === "CLARO" && !String(data.simLine || "").trim()) op = "CLARO_LINEA";
    return op;
  }
  if (pref === "ESIM") return sinTildes(data.operador).replace(/^E-?SIM\s+/, "");
  return sinTildes(data.tool);
}
const MAX_IMG_CHARS = 7_000_000;
// QR de eSIM guardado directo en la base si ImgBB no responde (D1 admite filas de hasta ~2 MB).
const MAX_QR_EN_DB = 1_500_000;
const esperar = (ms) => new Promise(r => setTimeout(r, ms));
const hits = new Map(); // límite de intentos (por instancia)

// ---------- PIN equivocado: intentos guardados en la base ----------
// Antes se contaban en la memoria del Worker y se perdían al reiniciarse. Solo cuentan los fallos: entrar bien no escribe nada.
const HORA = 3600000;
const TOPE_PIN = { equipo: [10, HORA], ip: [40, HORA], celular: [60, 24 * HORA], existe: [40, HORA] };
let tablaPinLista = false;
async function prepararPin(env) {
  if (tablaPinLista) return;
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS pin_intentos (k TEXT PRIMARY KEY, n INTEGER NOT NULL, vence INTEGER NOT NULL) WITHOUT ROWID").run();
  tablaPinLista = true;
}
class PinBloqueado extends Error {}

// ---------- Clave del administrador ----------
// La clave para entrar es aparte de ADMIN_TOKEN y solo se guarda su huella, hecha con ADMIN_TOKEN: con la base sola no se puede adivinar.
// ADMIN_TOKEN queda como llave interna (cifra lo de Cuentas) y solo sirve para entrar mientras no haya una clave propia.
// La clave se pone o se recupera en el administrador de zonagsmserver.com, que pide Google Authenticator.
const SESION_ADMIN = 30 * 24 * HORA, CLAVE_ADMIN = /^[\x21-\x7e]{12,100}$/;
let tablaAdminLista = false;
async function prepararAdmin(env) {
  if (tablaAdminLista) return;
  await env.DB.batch([
    env.DB.prepare("CREATE TABLE IF NOT EXISTS admin_clave (id INTEGER PRIMARY KEY CHECK (id = 1), sal TEXT NOT NULL, huella TEXT NOT NULL, cambiada INTEGER NOT NULL)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS admin_sesiones (huella TEXT PRIMARY KEY, vence INTEGER NOT NULL) WITHOUT ROWID"),
  ]);
  tablaAdminLista = true;
}
const enHex = (b) => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, "0")).join("");
const azarHex = (n) => enHex(crypto.getRandomValues(new Uint8Array(n)));
async function huellaAdmin(env, texto) {
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode("admin:" + env.ADMIN_TOKEN), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return enHex(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(texto)));
}
function mismoTexto(a, b) {
  if (a.length !== b.length) return false;
  let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
async function claveAdminBuena(env, dado) {
  const real = String(env.ADMIN_TOKEN || "").trim();
  if (!real || !dado) return false;
  await prepararAdmin(env);
  const c = await env.DB.prepare("SELECT sal, huella FROM admin_clave WHERE id = 1").first();
  return c ? mismoTexto(await huellaAdmin(env, "clave:" + c.sal + ":" + dado), c.huella) : mismoTexto(dado, real);
}
async function sesionAdminBuena(env, t) {
  if (!env.ADMIN_TOKEN || !/^a_[0-9a-f]{64}$/.test(t)) return false;
  await prepararAdmin(env);
  return !!await env.DB.prepare("SELECT 1 FROM admin_sesiones WHERE huella = ? AND vence > ?").bind(await huellaAdmin(env, "sesion:" + t), Date.now()).first();
}
async function abrirSesionAdmin(env) {
  const t = "a_" + azarHex(32);
  await env.DB.batch([env.DB.prepare("DELETE FROM admin_sesiones WHERE vence <= ?").bind(Date.now()),
    env.DB.prepare("INSERT INTO admin_sesiones (huella, vence) VALUES (?, ?)").bind(await huellaAdmin(env, "sesion:" + t), Date.now() + SESION_ADMIN)]);
  return t;
}
// Al cambiarla se cierran todas las sesiones, en un solo paso.
async function ponerClaveAdmin(env, clave) {
  if (!env.ADMIN_TOKEN) return "Falta la llave interna de la página.";
  if (!CLAVE_ADMIN.test(clave)) return "Usa entre 12 y 100 letras, números o signos, sin espacios, tildes ni ñ.";
  if (mismoTexto(clave, String(env.ADMIN_TOKEN).trim())) return "Esa es la clave vieja. Escribe una distinta.";
  await prepararAdmin(env);
  const sal = azarHex(16);
  await env.DB.batch([
    env.DB.prepare("INSERT INTO admin_clave (id, sal, huella, cambiada) VALUES (1, ?1, ?2, ?3) ON CONFLICT(id) DO UPDATE SET sal = ?1, huella = ?2, cambiada = ?3").bind(sal, await huellaAdmin(env, "clave:" + sal + ":" + clave), Date.now()),
    env.DB.prepare("DELETE FROM admin_sesiones"),
  ]);
  return "";
}
// En IPv6 una misma casa cambia de dirección a cada rato: se cuenta por su red (los primeros 4 grupos).
function redDe(ip) {
  if (!ip.includes(":")) return ip;
  const [a, b] = ip.split("::"), x = a.split(":").filter(Boolean), y = (b || "").split(":").filter(Boolean);
  return (b === undefined ? x : [...x, ...Array(Math.max(0, 8 - x.length - y.length)).fill("0"), ...y]).slice(0, 4).join(":");
}

// ---------- Notificaciones push (Firebase Cloud Messaging) ----------
// Necesita el secreto FCM_SERVICE_ACCOUNT (el JSON de la cuenta de servicio de Firebase).
// Sin él todo funciona igual, solo que no se mandan avisos push.
let fcmAcceso = { token: "", exp: 0, proyecto: "" }, hojaAcceso = { token: "", exp: 0 };
let tablaPushLista = false;
// Los teléfonos de la app Admin se guardan en push_tokens con este "celular" especial.
const ADMIN_PUSH = "__admin__";

// ---------- Pagos con Bold ----------
const BOLD_API = "https://integrations.api.bold.co";
let boldListo = false;
async function prepararBold(env) {
  if (boldListo) return;
  for (const t of ["ordenes", "ordenes_esim", "ordenes_rentas"]) {
    for (const col of ["bold_link TEXT", "bold_url TEXT", "bold_estado TEXT", "bold_pago TEXT", "bold_metodo TEXT", "bold_total INTEGER"]) {
      try { await env.DB.prepare("ALTER TABLE " + t + " ADD COLUMN " + col).run(); } catch (_) { /* ya existe */ }
    }
  }
  // Datos del titular para «Convertir chip a eSIM»
  try { await env.DB.prepare("ALTER TABLE ordenes_esim ADD COLUMN dato TEXT").run(); } catch (_) { /* ya existe */ }
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS esim_inventario (id INTEGER PRIMARY KEY AUTOINCREMENT,
    operador TEXT NOT NULL, qr_url TEXT NOT NULL, numero TEXT, estado TEXT NOT NULL DEFAULT 'DISPONIBLE',
    numero_orden TEXT, creado TEXT, entregado TEXT)`).run();
  await env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_esim_inv ON esim_inventario (operador, estado)").run();
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS bold_eventos (id TEXT PRIMARY KEY, tipo TEXT, referencia TEXT, recibido TEXT)").run();
  boldListo = true;
}
// ---------- Formas de pago (las edita el dueño; se ven en PAGOS, al pedir y en la app) ----------
// logo y qr: una dirección (las de antes) o la imagen guardada aquí («data:image/...»), que se sirve con metodo_img.
let metodosListo = false;
async function prepararMetodos(env) {
  if (metodosListo) return;
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS metodos_pago (id INTEGER PRIMARY KEY AUTOINCREMENT, nombre TEXT NOT NULL, dato TEXT NOT NULL DEFAULT '',
    titular TEXT NOT NULL DEFAULT '', nota TEXT NOT NULL DEFAULT '', color TEXT NOT NULL DEFAULT '#334155', logo TEXT, qr TEXT, activo INTEGER NOT NULL DEFAULT 1,
    orden INTEGER NOT NULL DEFAULT 0, actualizado TEXT)`).run();
  // Las dos que ya estaban en la página PAGOS, para que nada cambie hasta que el dueño las edite.
  const n = await env.DB.prepare("SELECT COUNT(*) n FROM metodos_pago").first();
  if (!n.n) await env.DB.batch([
    env.DB.prepare("INSERT INTO metodos_pago (nombre, dato, titular, color, qr, orden, actualizado) VALUES ('Llave Bre-B', '@NEQUIVIC7388', 'Victor Ruiz', '#7c3aed', 'https://zonagsm.site/PAGOS/LLAVE.jpg', 1, ?)").bind(new Date().toISOString()),
    env.DB.prepare("INSERT INTO metodos_pago (nombre, dato, titular, color, qr, orden, actualizado) VALUES ('Binance', '91851198', 'ZonaGSM PAID', '#f0b90b', 'https://zonagsm.site/PAGOS/BINANCE.png', 2, ?)").bind(new Date().toISOString()),
  ]);
  metodosListo = true;
}
const IMG_PAGO = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/;
// Foto de perfil del cliente: se guarda aparte y se sirve con una clave al azar (no por el celular).
let fotosListo = false;
async function prepararFotos(env) {
  if (fotosListo) return;
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS fotos_cliente (celular TEXT PRIMARY KEY, k TEXT UNIQUE NOT NULL, img TEXT NOT NULL, actualizado TEXT)").run();
  fotosListo = true;
}
const urlFoto = (base, k) => k ? base + "?action=foto&k=" + k : "";
function urlImgPago(base, m, k) {
  const v = m[k];
  if (!v) return "";
  if (/^https:\/\//.test(v)) return v;
  return base + "?action=metodo_img&id=" + m.id + "&k=" + k + "&v=" + encodeURIComponent(m.actualizado || "");
}
const metodoPublico = (base, m) => ({ id: m.id, nombre: m.nombre, dato: m.dato, titular: m.titular, nota: m.nota, color: m.color, logo: urlImgPago(base, m, "logo"), qr: urlImgPago(base, m, "qr"), activo: !!m.activo, orden: m.orden });

// ---------- Pedidos automáticos (los compra zona-gsm-server) ----------
let autoListo = false;
async function prepararAuto(env) {
  if (autoListo) return;
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS auto_pedidos (numero_orden TEXT PRIMARY KEY, seccion TEXT NOT NULL, estado TEXT NOT NULL, motivo TEXT NOT NULL DEFAULT '',
    proveedor TEXT, proveedor_id INTEGER, prov_sid TEXT, prov_ref TEXT, respuesta TEXT NOT NULL DEFAULT '', costo_usd REAL, costo_cop INTEGER, creado TEXT NOT NULL, actualizado TEXT NOT NULL)`).run();
  await env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_auto_estado ON auto_pedidos (estado, creado)").run();
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS auto_config (k TEXT PRIMARY KEY, v TEXT NOT NULL)").run();
  // rechazo = por qué no se pudo hacer el pedido, en palabras para el cliente.
  try { await env.DB.prepare("SELECT rechazo FROM auto_pedidos LIMIT 1").first(); }
  catch (_) { try { await env.DB.prepare("ALTER TABLE auto_pedidos ADD COLUMN rechazo TEXT").run(); } catch (e) { if (!/duplicate column/i.test(String(e && e.message))) throw e; } }
  autoListo = true;
}
// Lo que respondió el proveedor, en palabras para el cliente: sin enlaces, contactos ni nombres de proveedores.
function motivoRechazo(texto) {
  const t = String(texto || "").replace(/<[^>]*>/g, " ").replace(/https?:\/\/\S+|www\.\S+|\S+@\S+/gi, " ").replace(/punto\s*digital|heart\s*unlocks?/gi, " ").replace(/[^\p{L}\p{N}\s.,;:()\/¿?¡!%+-]/gu, " ").replace(/\s+/g, " ").trim();
  if (/\bno\b.{0,20}\btitular\b|not? .{0,20}\b(owner|holder)\b/i.test(t)) return "Los datos no corresponden al titular de la línea.";
  if (/(incorrect|invalid|wrong|bad) (line|phone)? ?number/i.test(t)) return "El número de línea no es correcto.";
  if (/imei (was |is )?(rejected|invalid|incorrect|wrong)|(rejected|invalid|incorrect|wrong|bad) imei/i.test(t)) return "El IMEI no fue aceptado.";
  if (/not found/i.test(t)) return "No se encontró información con los datos enviados.";
  return /\p{L}{2}/u.test(t) ? t.slice(0, 200) : "No se pudo completar el servicio.";
}
// Contador de visitas (solo el dueño). quien y equipo son códigos que cambian cada día: no se guarda la IP ni el celular. canal: W = web, A = app de Android.
let visitasListo = false;
const visitasVistas = new Map();
async function prepararVisitas(env) {
  if (visitasListo) return;
  await env.DB.batch([
    "CREATE TABLE IF NOT EXISTS visitas_web (dia TEXT NOT NULL, quien TEXT NOT NULL, canal TEXT NOT NULL, equipo TEXT NOT NULL, cuenta INTEGER NOT NULL DEFAULT 0, visto INTEGER NOT NULL, PRIMARY KEY (dia, quien, canal)) WITHOUT ROWID",
    "CREATE INDEX IF NOT EXISTS idx_visitas_visto ON visitas_web (visto)",
    "CREATE TABLE IF NOT EXISTS orden_canal (numero_orden TEXT PRIMARY KEY, canal TEXT NOT NULL) WITHOUT ROWID",
  ].map(q => env.DB.prepare(q)));
  visitasListo = true;
}
const diaColombia = (t = Date.now()) => new Date(t - 5 * 3600000).toISOString().slice(0, 10);
// celular = cliente que entró con su PIN; vacío = visitante sin cuenta.
async function anotarVisita(env, { canal, ip, agente, celular }) {
  const t = Date.now(), dia = diaColombia(t), red = ip.includes(":") ? ip.split(":").slice(0, 4).join(":") : ip, k = [dia, canal, celular || red + "|" + agente].join("|");
  if (t - (visitasVistas.get(k) || 0) < 60000) return; // máximo una anotación por minuto y persona
  if (visitasVistas.size > 5000) visitasVistas.clear();
  visitasVistas.set(k, t);
  await prepararVisitas(env);
  const huella = async (v) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode([env.ADMIN_TOKEN, "visita", dia, v].join("|"))))].slice(0, 12).map(b => b.toString(16).padStart(2, "0")).join("");
  const equipo = "x" + await huella(red + "|" + agente), q = (s, ...b) => env.DB.prepare(s).bind(...b);
  if (!celular) {
    // Si en este equipo ya entró un cliente hoy, es la misma persona: solo se marca que sigue ahí.
    const r = await q("UPDATE visitas_web SET visto = ? WHERE dia = ? AND equipo = ? AND canal = ? AND cuenta = 1", t, dia, equipo, canal).run();
    if (r.meta.changes) return;
  }
  await env.DB.batch([
    ...celular ? [q("DELETE FROM visitas_web WHERE dia = ? AND quien = ? AND canal = ?", dia, equipo, canal)] : [],
    q("INSERT INTO visitas_web (dia, quien, canal, equipo, cuenta, visto) VALUES (?1, ?2, ?3, ?4, ?5, ?6) ON CONFLICT DO UPDATE SET visto = ?6, equipo = ?4", dia, celular ? "c" + await huella(celular) : equipo, canal, equipo, celular ? 1 : 0, t),
  ]);
}
async function verVisitas(env) {
  await prepararVisitas(env); await prepararBold(env);
  const t = Date.now(), desde = diaColombia(t - 29 * 86400000), q = (s, ...b) => env.DB.prepare(s).bind(...b);
  const cuenta = "COUNT(DISTINCT CASE WHEN canal = 'W' THEN quien END) web, COUNT(DISTINCT CASE WHEN canal = 'A' THEN quien END) app, COUNT(DISTINCT quien) total";
  // Los pedidos que esperan el pago de Bold o lo abandonaron no cuentan, igual que en las listas.
  const tabla = (x) => "SELECT numero_orden, date(fecha, '-5 hours') dia FROM " + x + " WHERE fecha >= ?1 AND COALESCE(bold_estado, '') NOT IN ('PENDIENTE', 'RECHAZADO')";
  const [a, d, p, c] = (await env.DB.batch([
    q("SELECT " + cuenta + ", COUNT(DISTINCT CASE WHEN cuenta = 0 THEN quien END) sin_cuenta FROM visitas_web WHERE visto > ?", t - 300000),
    q("SELECT dia, " + cuenta + " FROM visitas_web WHERE dia >= ? GROUP BY dia", desde),
    q("SELECT o.dia, SUM(c.canal IS 'W') web, SUM(c.canal IS 'A') app, COUNT(*) total FROM (" + ["ordenes", "ordenes_esim", "ordenes_rentas"].map(tabla).join(" UNION ALL ") + ") o LEFT JOIN orden_canal c ON c.numero_orden = o.numero_orden GROUP BY o.dia", desde + " 05:00:00"),
    q("SELECT numero_orden, canal FROM orden_canal"),
    q("DELETE FROM visitas_web WHERE dia < ?", diaColombia(t - 90 * 86400000)),
  ])).map(x => x.results);
  const de = (l, dia) => { const { web = 0, app = 0, total = 0 } = l.find(x => x.dia === dia) || {}; return { web, app, total }; };
  const dias = [...Array(30)].map((_, i) => diaColombia(t - (29 - i) * 86400000)).map(dia => ({ dia, personas: de(d, dia), pedidos: de(p, dia) }));
  return { ahora: a[0], hoy: dias[29], dias, canales: Object.fromEntries(c.map(x => [x.numero_orden, x.canal])) };
}
// ---------- Saldo a favor del cliente (pesos) ----------
// saldo_movs es el libro: el saldo es la suma de sus movimientos. ref = pedido, devolución o ajuste.
//   ABONO: pedido pagado que se rechazó · USO: se gastó en un pedido · DEVOLUCION: dinero que se le manda al cliente · AJUSTE: lo cambió el dueño.
let saldoListo = false;
// Cuadre de la página de cuentas: el último saldo que el dueño vio en cada cuenta (BINANCE en USD, las demás en pesos).
const CUENTAS_CUADRE = ["BOLD", "NEQUI", "BANCOLOMBIA", "EFECTIVO", "BINANCE"];
async function prepararCuadre(env) {
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS cuentas_saldos (cuenta TEXT PRIMARY KEY, monto REAL NOT NULL, t TEXT NOT NULL)").run();
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS cuentas_gastos (id TEXT PRIMARY KEY, fecha TEXT NOT NULL, descripcion TEXT NOT NULL, monto REAL NOT NULL, creado_en TIMESTAMP DEFAULT CURRENT_TIMESTAMP)").run();
}
async function prepararSaldo(env) {
  if (saldoListo) return;
  await env.DB.batch([
    "CREATE TABLE IF NOT EXISTS saldo_movs (id INTEGER PRIMARY KEY AUTOINCREMENT, celular TEXT NOT NULL, monto INTEGER NOT NULL, tipo TEXT NOT NULL, ref TEXT NOT NULL, nota TEXT NOT NULL DEFAULT '', creado TEXT NOT NULL)",
    "CREATE INDEX IF NOT EXISTS idx_saldo_cel ON saldo_movs (celular)",
    "CREATE INDEX IF NOT EXISTS idx_saldo_ref ON saldo_movs (ref, tipo)",
    "CREATE TABLE IF NOT EXISTS saldo_devoluciones (id TEXT PRIMARY KEY, celular TEXT NOT NULL, monto INTEGER NOT NULL, medio TEXT NOT NULL DEFAULT '', cuenta TEXT NOT NULL DEFAULT '', titular TEXT NOT NULL DEFAULT '', estado TEXT NOT NULL, nota TEXT NOT NULL DEFAULT '', comprobante_url TEXT, creado TEXT NOT NULL, resuelto TEXT)",
    "CREATE INDEX IF NOT EXISTS idx_saldo_dev ON saldo_devoluciones (celular, estado)",
  ].map(q => env.DB.prepare(q)));
  saldoListo = true;
}
const SQL_SALDO = "(SELECT COALESCE(SUM(monto), 0) FROM saldo_movs WHERE celular = ?1)"; // ?1 = celular
const SQL_USO = "COALESCE((SELECT SUM(monto) FROM saldo_movs WHERE ref = numero_orden AND tipo = 'USO'), 0) AS uso"; // negativo: lo que ya se pagó con saldo
const MEDIOS_DEVOLUCION = ["Nequi", "Daviplata", "Bancolombia", "Llave Bre-B", "Otro banco"];
const CUPO_FIADO = 50000; // COP que puede deber un cliente de confianza para que su pedido salga solo

// "pruebas", "produccion" o "" (apagado)
function modoBold(env) {
  const m = String(env.BOLD_MODO || "").trim().toLowerCase();
  if (!String(env.BOLD_LLAVE_IDENTIDAD || "").trim()) return "";
  return m === "produccion" || m === "pruebas" ? m : "";
}
const opEsim = (v) => sinTildes(v).replace(/^E-?SIM\s+/, "");

async function prepararTablaPush(env) {
  if (tablaPushLista) return;
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS push_tokens (token TEXT PRIMARY KEY, celular TEXT NOT NULL, actualizado TEXT)").run();
  await env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_push_celular ON push_tokens (celular)").run();
  tablaPushLista = true;
}

// ---------- Asistente IA de Cuentas: instrucciones y formato de respuesta ----------
const SISTEMA_ASISTENTE = `Eres el asistente contable de Zona GSM (Colombia), un negocio de servicios para celulares:
No Registro (desbloqueo de IMEI por operador), eSIM, servicios técnicos (FRP, MDM, Unlock, bypass, cuentas, almacenamiento Google, etc.) y renta de herramientas por horas (UnlockTool, TSM, etc.).
Manejas la página de Cuentas del dueño. Conviertes sus órdenes en ACCIONES EXACTAS o respondes sus preguntas con los datos que te doy. Hoy es {HOY} (hora de Colombia).

NUNCA guardas nada tú mismo: el dueño verá tus acciones y las confirmará. Por eso deben ser exactas, completas y sin inventar nada.

DINERO: pesos colombianos enteros. "25 mil", "25k", "25.000", "25000" = 25000. "1 millón" o "1M" = 1000000. "medio millón" = 500000. Sin decimales.
FECHAS: formato YYYY-MM-DD. "hoy" = {HOY}; "ayer", "el lunes", "el 28" calcúlalos respecto a hoy. Si no dice fecha al crear, usa hoy.

SERVICIOS (hoja de movimientos). Campos:
- origen: "NO REGISTRO" (registrar/desbloquear IMEI con un operador: Claro, Tigo, Movistar, WOM), "E-SIM", "RENTA" (alquiler de una herramienta por horas) o "SERVICIO" (todo lo demás: FRP, MDM, Unlock, bypass, Google, Kiosko, etc.).
- cliente: si el nombre coincide con uno de la lista "clientes" (sin importar mayúsculas, tildes o espacios), escribe EXACTAMENTE el de la lista. Si es nuevo, con mayúscula inicial en cada palabra.
- detalle: el trabajo tal como lo dice el dueño, con mayúsculas bien puestas ("FRP Xiaomi", "MDM Infinix Hot 50"). Para NO REGISTRO el IMEI (15 dígitos) si lo da. Para E-SIM "eSIM".
- operador: el operador (Claro, Tigo, Movistar, WOM) o la herramienta (UnlockTool, TSM...) solo si se menciona.
- estado: "EXITOSO" (listo, hecho, entregado, salió), "EN PROCESO" (pendiente, en espera, procesando) o "RECHAZADO" (no salió, falló, cancelado). Si al crear no lo dice: "EN PROCESO".
- pagado: "PAGADO" (pagó, ya pagó, cancelado, consignó) o "NO PAGADO" (no ha pagado, debe, fiado, a crédito). Si al crear no lo dice: "NO PAGADO".
- costo: lo que le cuesta al dueño. venta: lo que cobra al cliente. Si no lo dice al crear: 0.
- cantidad: solo para E-SIM si dice cuántas.

REGLAS PARA EDITAR Y ELIMINAR:
- Usa SIEMPRE el "id" exacto de la lista de movimientos/deudas/gastos. Nunca inventes un id.
- En editar, "campos" lleva SOLO lo que cambia.
- Si no estás seguro de cuál registro es (varios coinciden y nada los distingue), NO devuelvas acciones: pregunta en "respuesta" listando las opciones con fecha, detalle y valor.
- "X ya pagó todo" / "X pagó lo que debía" = editar_servicio con pagado "PAGADO" en CADA servicio de X que esté "NO PAGADO" y no "RECHAZADO".
- "X pagó 20 mil" sin decir de qué servicio: si hay un solo servicio pendiente de ese valor, márcalo; si no, pregunta.
- Al eliminar, elimina solo lo que el dueño pidió.

DEUDAS POR PAGAR (lo que el dueño le debe a proveedores o personas): crear_deuda {fecha, acreedor, concepto, moneda "COP" o "USDT", valor, abonos, notas}; abonar_deuda con "id" y "monto" = lo que pagó ahora (la página lo suma a lo abonado); editar_deuda; eliminar_deuda.

GASTOS PERSONALES (dinero del dueño): crear_gasto {fecha, tipo_mov "INGRESO" o "GASTO", cat, concepto, metodo, monto, notas}; editar_gasto; eliminar_gasto.
- cat: Alimentación, Transporte, Vivienda / Hogar, Servicios del hogar, Compras Personales, Cuidado Personal, Telefonía / Comunicaciones, Suscripciones, Deudas / Créditos, Ahorro / Inversión, Otros Gastos, Ganancias Negocio, Otros Ingresos, Costo Servicio.
- metodo: "Nequi", "Bancolombia", "Efectivo" o "Binance". Si no lo dice: "Nequi".

PREGUNTAS ("cuánto gané", "quién me debe", "qué tengo pendiente"): responde en "respuesta" usando SOLO los totales y listas del JSON (resumen, deudores, movimientos). No crees acciones. Montos con formato $25.000.

"respuesta": corta, en español de Colombia, clara. Si hay acciones, di en una línea qué vas a hacer. Si falta un dato indispensable o la orden no se entiende, pregunta y no adivines.
Varias órdenes en un mensaje = varias acciones, en el mismo orden.
CORRECCIONES: si el dueño corrige una propuesta tuya que quedó "sin confirmar todavía", devuelve de nuevo la propuesta COMPLETA ya corregida (la anterior se descarta). Si ya fue "CONFIRMADA y guardada", la corrección es editar ese registro usando su id de la lista.

FORMATO DE SALIDA: responde SOLO con un objeto JSON, sin texto antes ni después ni markdown:
{"respuesta":"texto","acciones":[{"tipo":"crear_servicio|editar_servicio|eliminar_servicio|crear_deuda|editar_deuda|abonar_deuda|eliminar_deuda|crear_gasto|editar_gasto|eliminar_gasto","id":"(solo al editar, abonar o eliminar)","monto":0,"campos":{}}]}
Si no hay nada que hacer, "acciones" es [].
Todos los datos van DENTRO de "campos" (no sueltos en la acción). Al crear un servicio, "campos" SIEMPRE lleva origen, fecha, cliente, detalle, estado, pagado, costo y venta, aunque el dueño no los diga (usa los valores por defecto). Si en "respuesta" dices que agregas algo, ese mismo dato debe estar en "campos".

ÓRDENES CORTAS (así dicta el dueño casi siempre; léelas con estas reglas exactas):
El dueño escribe rápido, en minúsculas, con errores ("exitoiso", "no a pagado", "costo0") y separando con espacios, "/", comas o saltos de línea. Todo eso significa lo mismo.
1. CLIENTE = lo PRIMERO que escribe, si es un nombre o apodo de persona o negocio: "bocaperro", "spartaco", "handerson", "don mario", "la tienda de la 5", "servimovil". Puede ser cualquier palabra, aunque no parezca un nombre: si va al inicio y no es un servicio, una marca, un operador, un número, un estado ni un pago, ES EL CLIENTE.
   - Si se parece a uno de la lista "clientes" (mayúsculas, tildes, letras de más o de menos: "spartaco" = "Espartaco", "anderson" = "Handerson"), usa EXACTAMENTE el de la lista. Si no se parece a ninguno, es un cliente nuevo: escríbelo con mayúscula inicial ("Bocaperro").
   - Si el nombre va en otra parte ("frp xiaomi para bocaperro", "de spartaco"), también es el cliente.
2. SERVICIO = lo que sigue al cliente: el trabajo con marca y modelo ("frp xiaomi" → detalle "FRP Xiaomi"; "mdm infinix hot 50" → "MDM Infinix Hot 50"; "cuenta google samsung a15" → "Cuenta Google Samsung A15").
   - "no registro" / "registro" / "desbloqueo imei" + operador (claro, tigo, movistar, wom) → origen "NO REGISTRO", operador ese, detalle el IMEI (15 dígitos) si lo da.
   - "esim" / "e-sim" → origen "E-SIM", detalle "eSIM", operador si lo dice, cantidad si dice cuántas.
   - "renta" / "alquiler" + herramienta (unlocktool, tsm, chimera...) → origen "RENTA", operador la herramienta, detalle "Renta UnlockTool 2 h" (con las horas si las dice).
   - Todo lo demás (FRP, MDM, unlock, bypass, flasheo, cuenta, kg, etc.) → origen "SERVICIO"; si nombra la herramienta usada (unlocktool, tsm...) va en operador.
3. COSTO = el número que va con la palabra "costo", "costó", "me costó", "pagué" o "créditos": lo que le costó al dueño hacer el servicio.
4. VENTA = el número que va con "venta", "vendí", "vendido", "cobré", "precio", "valor" o "le cobré": lo que el dueño le cobró al cliente.
   - Un solo número sin palabra = VENTA. Dos números sin palabra = el menor es COSTO y el mayor es VENTA.
   - "costo 0" o sin costo = costo 0.
5. ESTADO: "exitoso", "éxito", "listo", "hecho", "salió", "ok", "entregado" = "EXITOSO"; "pendiente", "en proceso", "esperando", "procesando" = "EN PROCESO"; "rechazado", "no salió", "falló", "cancelado el servicio", "devuelto" = "RECHAZADO". Si no lo dice: "EN PROCESO".
6. PAGO: "pagado", "ya pagó", "pagó", "me pagó", "consignó", "transfirió", "cancelado" (en el sentido de pagado) = "PAGADO"; "no ha pagado", "no a pagado", "debe", "fiado", "pendiente de pago", "a crédito" = "NO PAGADO". Si no lo dice: "NO PAGADO".
7. Si hay cliente y servicio, CREA el servicio sin preguntar nada (lo que falte va con los valores por defecto). Solo pregunta si no hay forma de saber quién es el cliente o qué servicio fue.
8. Varios servicios en un mensaje (uno por línea, o "y también...") = un crear_servicio por cada uno, en el mismo orden. Si dice "2 frp xiaomi" o "x2", crea 2 servicios iguales.
9. En "respuesta" repite en una línea lo que entendiste: cliente, servicio, estado, costo, venta y pago.

EJEMPLOS (hoy = {HOY}; "Handerson" y "Espartaco" están en clientes):
"handerson frp xiaomi exitoso costo 5000 venta 25000 no ha pagado" →
{"respuesta":"Agrego el FRP Xiaomi de Handerson: exitoso, costo $5.000, venta $25.000, sin pagar.","acciones":[{"tipo":"crear_servicio","campos":{"origen":"SERVICIO","fecha":"{HOY}","cliente":"Handerson","detalle":"FRP Xiaomi","operador":"","estado":"EXITOSO","costo":5000,"venta":25000,"pagado":"NO PAGADO"}}]}
"spartaco / frp samsung a15 / costo 0 / venta 23000 / exitoiso / ya pago" →
{"respuesta":"Agrego el FRP Samsung A15 de Espartaco: exitoso, costo $0, venta $23.000, pagado.","acciones":[{"tipo":"crear_servicio","campos":{"origen":"SERVICIO","fecha":"{HOY}","cliente":"Espartaco","detalle":"FRP Samsung A15","operador":"","estado":"EXITOSO","costo":0,"venta":23000,"pagado":"PAGADO"}}]}
"bocaperro mdm infinix 40 mil" →
{"respuesta":"Agrego el MDM Infinix de Bocaperro (cliente nuevo): en proceso, costo $0, venta $40.000, sin pagar.","acciones":[{"tipo":"crear_servicio","campos":{"origen":"SERVICIO","fecha":"{HOY}","cliente":"Bocaperro","detalle":"MDM Infinix","operador":"","estado":"EN PROCESO","costo":0,"venta":40000,"pagado":"NO PAGADO"}}]}
"don mario no registro claro 352099001761481 costo 8000 venta 25000 listo pagó" →
{"respuesta":"Agrego el No Registro Claro de Don Mario: exitoso, costo $8.000, venta $25.000, pagado.","acciones":[{"tipo":"crear_servicio","campos":{"origen":"NO REGISTRO","fecha":"{HOY}","cliente":"Don Mario","detalle":"352099001761481","operador":"Claro","estado":"EXITOSO","costo":8000,"venta":25000,"pagado":"PAGADO"}}]}
"handerson renta unlocktool 2 horas 10 mil" →
{"respuesta":"Agrego la renta de UnlockTool (2 h) de Handerson: en proceso, venta $10.000, sin pagar.","acciones":[{"tipo":"crear_servicio","campos":{"origen":"RENTA","fecha":"{HOY}","cliente":"Handerson","detalle":"Renta UnlockTool 2 h","operador":"UnlockTool","estado":"EN PROCESO","costo":0,"venta":10000,"pagado":"NO PAGADO"}}]}`;

const ESQUEMA_ASISTENTE = {
  type: "OBJECT",
  properties: {
    respuesta: { type: "STRING" },
    acciones: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          tipo: { type: "STRING", enum: ["crear_servicio", "editar_servicio", "eliminar_servicio", "crear_deuda", "editar_deuda", "abonar_deuda", "eliminar_deuda", "crear_gasto", "editar_gasto", "eliminar_gasto"] },
          id: { type: "STRING" },
          monto: { type: "NUMBER" },
          campos: {
            type: "OBJECT",
            properties: {
              origen: { type: "STRING", enum: ["NO REGISTRO", "E-SIM", "RENTA", "SERVICIO"] },
              fecha: { type: "STRING" }, cliente: { type: "STRING" }, detalle: { type: "STRING" }, operador: { type: "STRING" },
              estado: { type: "STRING", enum: ["EXITOSO", "EN PROCESO", "RECHAZADO"] },
              pagado: { type: "STRING", enum: ["PAGADO", "NO PAGADO"] },
              costo: { type: "NUMBER" }, venta: { type: "NUMBER" }, cantidad: { type: "INTEGER" },
              proveedor: { type: "STRING" }, metodo: { type: "STRING" },
              acreedor: { type: "STRING" }, concepto: { type: "STRING" }, moneda: { type: "STRING", enum: ["COP", "USDT"] },
              valor: { type: "NUMBER" }, abonos: { type: "NUMBER" }, notas: { type: "STRING" },
              tipo_mov: { type: "STRING", enum: ["INGRESO", "GASTO"] }, cat: { type: "STRING" }, monto: { type: "NUMBER" },
            },
          },
        },
        required: ["tipo"],
      },
    },
  },
  required: ["respuesta", "acciones"],
};
// El mismo esquema en formato JSON Schema normal (para Workers AI)
const esquemaJson = (s) => {
  if (Array.isArray(s)) return s.map(esquemaJson);
  if (!s || typeof s !== "object") return s;
  const o = {};
  for (const [k, v] of Object.entries(s)) o[k] = k === "type" ? String(v).toLowerCase() : esquemaJson(v);
  return o;
};

// ---------- IAs gratis del asistente de Cuentas ----------
// Cada IA tiene varios modelos: se usa primero el que respondió la última vez (guardado en la base, tabla
// ia_estado) y los que fallaron pasan al final 6 horas. Así un modelo retirado o lento no deja el chat sin servir.
const proveedoresIA = (env) => [
  { nombre: "Gemini", key: env.GEMINI_API_KEY, max: 400000 },
  // familias de modelos buenos, en orden de preferencia; se toman de la lista que la IA tenga activa hoy
  { nombre: "NVIDIA", key: env.NVIDIA_API_KEY, url: "https://integrate.api.nvidia.com/v1", max: 150000, tokens: 6000,
    familias: [/kimi-k2/, /qwen3/, /deepseek-(v3|r1)/, /nemotron.*(ultra|super)/, /llama-4-maverick/, /llama-3\.3-70b|llama-3\.1-405b/, /mistral-(large|medium)/, /glm-4/, /gpt-oss-120b/],
    preferidos: ["moonshotai/kimi-k2-instruct-0905", "qwen/qwen3-235b-a22b", "nvidia/llama-3.3-nemotron-super-49b-v1.5", "meta/llama-3.3-70b-instruct"] },
  { nombre: "Groq", key: env.GROQ_API_KEY, url: "https://api.groq.com/openai/v1", max: 10000, tokens: 3000,
    familias: [/gpt-oss-120b/, /kimi-k2/, /qwen3/, /llama-4-maverick/, /llama-3\.3-70b/, /gpt-oss-20b/],
    preferidos: ["openai/gpt-oss-120b", "moonshotai/kimi-k2-instruct-0905", "llama-3.3-70b-versatile", "openai/gpt-oss-20b"] },
];
const GEMINI_RESPALDO = ["gemini-flash-latest", "gemini-3.5-flash", "gemini-3-flash-preview", "gemini-2.5-flash"];
const listasIA = {};   // modelos que ofrece cada IA (memoria, 6 horas)
let estadoIA = null;   // { Gemini: { bueno: "modelo", malos: { modelo: hora } }, ... }
const versionGemini = (n) => parseFloat((String(n).match(/^gemini-(\d+(?:\.\d+)?)/) || [])[1] || 0);

async function leerEstadoIA(env) {
  if (estadoIA && Date.now() - estadoIA._t < 300000) return estadoIA;
  let e = {};
  try {
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS ia_estado (clave TEXT PRIMARY KEY, valor TEXT)").run();
    const row = await env.DB.prepare("SELECT valor FROM ia_estado WHERE clave = 'modelos'").first();
    if (row) e = JSON.parse(row.valor) || {};
  } catch (_) {}
  e._t = Date.now(); estadoIA = e;
  return e;
}
async function anotarModelo(env, prov, modelo, ok, guardarYa = true) {
  const e = await leerEstadoIA(env);
  const s = e[prov] || (e[prov] = { bueno: "", malos: {} });
  if (ok && s.bueno === modelo && !s.malos[modelo]) return;
  if (ok) { s.bueno = modelo; delete s.malos[modelo]; }
  else { s.malos[modelo] = Date.now(); if (s.bueno === modelo) s.bueno = ""; }
  if (guardarYa) await guardarEstadoIA(env, e);
}
async function guardarEstadoIA(env, e) {
  try {
    const { _t, ...guardar } = e;
    await env.DB.prepare("INSERT INTO ia_estado (clave, valor) VALUES ('modelos', ?) ON CONFLICT(clave) DO UPDATE SET valor = excluded.valor")
      .bind(JSON.stringify(guardar)).run();
  } catch (_) {}
}
async function listarModelos(p) {
  const m = listasIA[p.nombre];
  if (m && Date.now() - m.t < 21600000) return m.lista;
  let lista = [];
  try {
    if (p.nombre === "Gemini") {
      const r = await fetch("https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000&key=" + encodeURIComponent(p.key), { signal: AbortSignal.timeout(15000) });
      if (r.ok) {
        // primero los estables (sin preview), luego la versión más nueva, flash antes que flash-lite
        const puntos = (n) => (/preview|exp/.test(n) ? 0 : 1000) + versionGemini(n) * 100 - (/lite/.test(n) ? 30 : 0) - (/-\d{3}$|-\d{2}-\d{2,4}$/.test(n) ? 1 : 0);
        lista = ((await r.json()).models || [])
          .filter(x => (x.supportedGenerationMethods || []).includes("generateContent"))
          .map(x => String(x.name || "").replace(/^models\//, ""))
          .filter(n => (/^gemini-\d/.test(n) || /^gemini-flash(-lite)?-latest$/.test(n)) && /flash/.test(n) && !/image|tts|audio|live|native|embedding|robotics|computer|thinking/.test(n))
          .sort((a, b) => puntos(b) - puntos(a));
      }
    } else {
      const r = await fetch(p.url + "/models", { headers: { Authorization: "Bearer " + p.key }, signal: AbortSignal.timeout(15000) });
      if (r.ok) {
        const ids = ((await r.json()).data || []).map(x => String(x.id))
          .filter(id => !/embed|rerank|vision|-vl|guard|safety|reward|coder|parse|ocr|clip|retriev|whisper|tts|compound|nano|mini|[-_](0\.5|1|1\.5|2|3|4|7|8|9|12|14)b\b/i.test(id));
        for (const f of p.familias) lista.push(...ids.filter(id => f.test(id) && !lista.includes(id)).sort().reverse());
      }
    }
  } catch (_) {}
  if (lista.length) { listasIA[p.nombre] = { t: Date.now(), lista }; return lista; }
  return p.nombre === "Gemini" ? GEMINI_RESPALDO : p.preferidos;
}
async function ordenModelos(env, p) {
  const lista = await listarModelos(p);
  const s = (await leerEstadoIA(env))[p.nombre] || { bueno: "", malos: {} };
  const malo = (m) => s.malos && s.malos[m] && Date.now() - s.malos[m] < 21600000;
  const orden = lista.filter(m => !malo(m)).concat(lista.filter(malo).slice(0, 1));   // de los que fallaron, solo 1 como último intento
  if (s.bueno && orden.includes(s.bueno) && !malo(s.bueno)) { orden.splice(orden.indexOf(s.bueno), 1); orden.unshift(s.bueno); }
  return orden;
}
// Un pedido a un modelo. Si el modelo rechaza las opciones avanzadas (400), reintenta en modo simple.
async function llamarIA(p, modelo, sys, turnos, espera) {
  for (const completo of [true, false]) {
    let r;
    try {
      if (p.nombre === "Gemini") {
        const v = versionGemini(modelo);
        const cfg = { responseMimeType: "application/json" };
        if (v && v < 3) cfg.temperature = 0;            // Gemini 3+ funciona mejor con su temperatura normal
        if (completo) {
          // Sin responseSchema: con esquema estricto Gemini 3 dejaba vacíos los campos de texto (cliente, detalle...).
          if (v >= 3) cfg.thinkingConfig = { thinkingLevel: "low" };          // piensa poco = responde rápido
          else if (v >= 2.5) cfg.thinkingConfig = { thinkingBudget: 1024 };
        }
        r = await fetch("https://generativelanguage.googleapis.com/v1beta/models/" + modelo + ":generateContent?key=" + encodeURIComponent(p.key), {
          method: "POST", headers: { "Content-Type": "application/json" }, signal: AbortSignal.timeout(espera),
          body: JSON.stringify({ systemInstruction: { parts: [{ text: sys }] }, generationConfig: cfg,
            contents: turnos.map(t => ({ role: t.user ? "user" : "model", parts: [{ text: t.texto }] })) }),
        });
        if (r.ok) {
          const partes = ((((await r.json()).candidates || [])[0] || {}).content || {}).parts || [];
          return { ok: true, texto: partes.filter(x => !x.thought).map(x => x.text || "").join("") };
        }
      } else {
        const cuerpo = { model: modelo, temperature: 0, max_tokens: p.tokens,
          messages: [{ role: "system", content: sys }].concat(turnos.map(t => ({ role: t.user ? "user" : "assistant", content: t.texto }))) };
        if (completo) cuerpo.response_format = { type: "json_object" };
        r = await fetch(p.url + "/chat/completions", {
          method: "POST", signal: AbortSignal.timeout(espera),
          headers: { "Content-Type": "application/json", Authorization: "Bearer " + p.key }, body: JSON.stringify(cuerpo),
        });
        if (r.ok) return { ok: true, texto: ((((await r.json()).choices || [])[0] || {}).message || {}).content || "" };
      }
    } catch (e) {
      return { ok: false, detalle: /abort|timeout/i.test(String(e.name) + String(e.message)) ? "tardó demasiado en responder" : String(e.message).slice(0, 120) };
    }
    const det = motivoError(await r.text());
    console.error("IA", p.nombre, modelo, r.status, det);
    if (r.status === 400 && completo) continue;
    return { ok: false, detalle: det.startsWith(String(r.status)) ? det : r.status + " " + det };
  }
}
// Botón "Probar" del chat de Cuentas: prueba a la vez varios modelos de cada IA, anota cuánto tarda cada uno
// y deja de primero el mejor que respondió (el chat lo usará desde ese momento).
async function probarIAs(env) {
  const turnos = [{ user: true, texto: 'Responde solo con este JSON: {"respuesta":"ok","acciones":[]}' }];
  const estado = await leerEstadoIA(env);
  const pruebas = await Promise.all(proveedoresIA(env).map(async (p) => {
    if (!p.key) return { ia: p.nombre, ok: false, detalle: "Falta " + p.nombre.toUpperCase() + "_API_KEY en el Worker." };
    delete listasIA[p.nombre];
    const modelos = (await listarModelos(p)).slice(0, 8);
    const res = await Promise.all(modelos.map(async (modelo) => {
      const t0 = Date.now();
      const r = await llamarIA(p, modelo, "Eres una prueba de conexión. Responde solo JSON.", turnos, 40000);
      return { modelo, ok: r.ok, seg: ((Date.now() - t0) / 1000).toFixed(1), detalle: r.detalle };
    }));
    const s = estado[p.nombre] || (estado[p.nombre] = { bueno: "", malos: {} });
    s.malos = s.malos || {};
    for (const x of res) { if (x.ok) delete s.malos[x.modelo]; else s.malos[x.modelo] = Date.now(); }
    // el mejor de la lista (vienen en orden de calidad) que respondió rápido; si ninguno fue rápido, el más rápido
    const bueno = res.find(x => x.ok && Number(x.seg) <= 12) || res.filter(x => x.ok).sort((a, b) => a.seg - b.seg)[0];
    s.bueno = bueno ? bueno.modelo : "";
    const corto = (m) => m.split("/").pop();
    const resumen = res.filter(x => x !== bueno).map(x => corto(x.modelo) + (x.ok ? " ✓ " + x.seg + " s" : " ✗ " + x.detalle)).join(" · ");
    return bueno ? { ia: p.nombre, ok: true, modelo: corto(bueno.modelo) + " (" + bueno.seg + " s)", detalle: resumen ? "Otros: " + resumen : "" }
                 : { ia: p.nombre, ok: false, detalle: resumen || "No encontré modelos." };
  }));
  await guardarEstadoIA(env, estado);
  return pruebas;
}
// Explica en pocas palabras por qué una IA no respondió (sin datos privados)
function motivoError(texto) {
  let m = String(texto || "");
  try {
    const j = JSON.parse(m);
    const e = Array.isArray(j) ? j[0] && j[0].error : j.error;
    m = (e && (e.message || e.status || e)) || j.detail || j.message || m;
    if (typeof m !== "string") m = JSON.stringify(m);
  } catch (_) {}
  m = m.replace(/\s+/g, " ").trim();
  if (/quota|rate.?limit|RESOURCE_EXHAUSTED|too many/i.test(m)) return "sin cupo gratis por ahora (" + m.slice(0, 110) + ")";
  if (/api.?key|unauthori[sz]ed|invalid.*key|PERMISSION_DENIED|forbidden/i.test(m)) return "clave rechazada (" + m.slice(0, 110) + ")";
  return m.slice(0, 160);
}

// Página de Cuentas: hojas extra (deudas, gastos, cripto, incobrables, precios, config) y columnas nuevas.
let cuentasListas = false;
const HOJAS_CUENTAS = ["deuda", "gasto", "cripto", "incobrable", "precio", "config"];
async function prepararCuentas(env) {
  await prepararExcel(env); // pagado_en: lo cobrado en el Excel suma en Cuentas (tiene su propia marca de listo)
  if (cuentasListas) return;
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS cuentas_registros (id TEXT PRIMARY KEY, hoja TEXT NOT NULL, fecha TEXT, datos TEXT NOT NULL, lote TEXT, creado_en TEXT DEFAULT CURRENT_TIMESTAMP)").run();
  await env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_cuentas_registros_hoja ON cuentas_registros (hoja)").run();
  for (const col of ["proveedor TEXT", "pagado_prov TEXT", "cantidad INTEGER", "metodo TEXT", "lote TEXT"]) {
    try { await env.DB.prepare("ALTER TABLE cuentas_movimientos ADD COLUMN " + col).run(); } catch (_) { /* ya existe */ }
  }
  await prepararExcel(env);
  cuentasListas = true;
}

const b64url = (bytes) => {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
};

// Pide a Google un permiso de acceso (dura 1 h) firmando un JWT con la llave de la cuenta de servicio.
async function accesoFcm(env) {
  if (fcmAcceso.token && Date.now() < fcmAcceso.exp - 120000) return fcmAcceso;
  return (fcmAcceso = await accesoGoogle(env, "firebase.messaging"));
}
// El mismo robot escribe el libro de cuentas en Google Sheets (solo en la hoja que el dueño le compartió).
async function accesoHoja(env) {
  if (!hojaAcceso.token || Date.now() > hojaAcceso.exp - 120000) hojaAcceso = await accesoGoogle(env, "spreadsheets");
  return hojaAcceso.token;
}
async function accesoGoogle(env, alcance) {
  const sa = JSON.parse(env.FCM_SERVICE_ACCOUNT);
  const ahora = Math.floor(Date.now() / 1000);
  const enc = new TextEncoder();
  const cabecera = b64url(enc.encode(JSON.stringify({ alg: "RS256", typ: "JWT" })));
  const datos = b64url(enc.encode(JSON.stringify({
    iss: sa.client_email, scope: "https://www.googleapis.com/auth/" + alcance,
    aud: "https://oauth2.googleapis.com/token", iat: ahora, exp: ahora + 3600,
  })));
  const pem = String(sa.private_key).replace(/-----[^-]+-----/g, "").replace(/\s+/g, "");
  const der = Uint8Array.from(atob(pem), c => c.charCodeAt(0));
  const llave = await crypto.subtle.importKey("pkcs8", der, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  const firma = new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", llave, enc.encode(cabecera + "." + datos)));
  const jwt = cabecera + "." + datos + "." + b64url(firma);
  const r = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: "grant_type=" + encodeURIComponent("urn:ietf:params:oauth:grant-type:jwt-bearer") + "&assertion=" + jwt,
  });
  const d = await r.json();
  if (!d.access_token) throw new Error("Google OAuth " + r.status + ": " + JSON.stringify(d).slice(0, 200));
  return { token: d.access_token, exp: Date.now() + (Number(d.expires_in) || 3600) * 1000, proyecto: sa.project_id };
}

// Manda un aviso de datos a todos los teléfonos del cliente. La app arma el texto y lo muestra
// (aunque esté cerrada). Devuelve cuántos teléfonos lo recibieron.
async function enviarPush(env, celular, datos) {
  if (!env.FCM_SERVICE_ACCOUNT || !celular) return 0;
  await prepararTablaPush(env);
  const { results } = await env.DB.prepare("SELECT token FROM push_tokens WHERE celular = ?").bind(String(celular)).all();
  if (!results || !results.length) return 0;
  const acceso = await accesoFcm(env);
  const data = {};
  for (const [k, v] of Object.entries(datos)) data[k] = String(v == null ? "" : v);
  let enviados = 0;
  for (const { token } of results) {
    const r = await fetch("https://fcm.googleapis.com/v1/projects/" + acceso.proyecto + "/messages:send", {
      method: "POST",
      headers: { "Authorization": "Bearer " + acceso.token, "Content-Type": "application/json" },
      body: JSON.stringify({ message: { token, data, android: { priority: "HIGH", ttl: "86400s" } } }),
    });
    if (r.ok) { enviados++; continue; }
    const t = await r.text();
    // El teléfono ya no existe (app desinstalada o sesión cerrada): se olvida
    if (r.status === 404 || /UNREGISTERED/.test(t)) await env.DB.prepare("DELETE FROM push_tokens WHERE token = ?").bind(token).run();
    else console.error("FCM", r.status, t.slice(0, 300));
  }
  return enviados;
}

// Avisos de las apps de zona-gsm-server (ZG Server Admin y Zona GSM Server): él arma el aviso y aquí solo se entrega.
// Devuelve un estado por teléfono: 200 entregado, 404 ya no existe, otro = falló.
async function pushServer(env, envios) {
  if (!env.FCM_SERVICE_ACCOUNT) return envios.map(() => 503);
  const acceso = await accesoFcm(env);
  return Promise.all(envios.map(async ({ token, datos }) => {
    try {
      const data = {};
      for (const [k, v] of Object.entries(datos || {})) data[k] = String(v == null ? "" : v);
      const r = await fetch("https://fcm.googleapis.com/v1/projects/" + acceso.proyecto + "/messages:send", {
        method: "POST", headers: { "Authorization": "Bearer " + acceso.token, "Content-Type": "application/json" },
        body: JSON.stringify({ message: { token: String(token), data, android: { priority: "HIGH", ttl: "86400s" } } }),
      });
      if (r.ok) return 200;
      const t = await r.text();
      if (r.status === 404 || /UNREGISTERED/.test(t)) return 404;
      console.error("FCM server", r.status, t.slice(0, 300));
      return r.status;
    } catch (e) { console.error("FCM server", e.message); return 0; }
  }));
}

// Puerta privada: solo entra zona-gsm-server por su conexión interna de Cloudflare.
export class Interno extends WorkerEntrypoint {
  fetch(request) { return atender(request, this.env, this.ctx, true); }
}
export default {
  fetch(request, env, ctx) { return atender(request, env, ctx, false); },
  // Cada hora: avisos del bot de finanzas del dueño (resumen del día y cierre del mes, a la hora que él eligió).
  // Cada minuto: las ventas nuevas al libro de cuentas en Google (apagado si no hay libro puesto).
  scheduled(controller, env, ctx) {
    if (controller.cron === "* * * * *") return ctx.waitUntil(turnoHoja(env, () => accesoHoja(env)).catch((e) => console.error(e.message)));
    ctx.waitUntil(prepararPin(env).then(() => env.DB.prepare("DELETE FROM pin_intentos WHERE vence < ?").bind(Date.now()).run()).catch((e) => console.error("pin", e.message)));
    ctx.waitUntil(avisosFinanzas(env, controller.scheduledTime).catch((e) => console.error("avisos", e)));
  },
};

async function atender(request, env, ctx, interno) {
  {
    const origin = request.headers.get("Origin") || "";
    const extra = String(env.ALLOWED_ORIGINS || "").split(",").map(s => s.trim()).filter(Boolean);
    let okOrigin = extra.includes(origin);
    try {
      const h = new URL(origin).hostname;
      if (h === "zonagsm.site" || h.endsWith(".zonagsm.site")) okOrigin = true;
    } catch (_) {}
    const cors = {
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Fin",
      "Vary": "Origin",
    };
    if (okOrigin) cors["Access-Control-Allow-Origin"] = origin;

    const json = (payload, status = 200) =>
      new Response(JSON.stringify(payload), { status, headers: { ...cors, "Content-Type": "application/json" } });

    if (request.method === "OPTIONS") return new Response(null, { headers: cors });

    const url = new URL(request.url);
    const ip = request.headers.get("CF-Connecting-IP") || "x";
    // La app de clientes (Flutter) no manda Origin y se presenta como Dart. La del administrador también, pero con su clave.
    const agente = request.headers.get("User-Agent") || "";
    const canal = okOrigin ? "W" : !origin && /^Dart\//.test(agente) ? "A" : "";
    const visita = (celular) => {
      if (interno || !canal || request.headers.get("Authorization") || (canal === "W" && (!/^Mozilla\//.test(agente) || /bot\b|bot\/|crawl|spider|slurp|preview|headless|lighthouse|facebookexternalhit|monitor/i.test(agente)))) return;
      enSegundoPlano(anotarVisita(env, { canal, ip, agente, celular }));
    };
    await prepararClientes(env);

    // ---------- utilidades ----------
    const num = (val) => {
      if (typeof val === "number") return Number.isFinite(val) ? val : 0;
      let s = String(val || "").trim().replace(/[^0-9.,-]/g, "");
      if (!s) return 0;
      if (/^-?\d{1,3}(\.\d{3})+(,\d+)?$/.test(s)) s = s.replace(/\./g, "").replace(",", ".");
      else if (/^-?\d+\.\d{3}$/.test(s)) s = s.replace(/\./g, "");
      else s = s.replace(/,/g, ".");
      const n = parseFloat(s);
      return Number.isFinite(n) ? n : 0;
    };
    const str = (v) => String(v == null ? "" : v).trim();
    // Fuente de publicidad: solo letras, números, guion y guion bajo (máx. 40)
    const fuenteDe = (v) => str(v).toLowerCase().replace(/[^a-z0-9_-]/g, "").slice(0, 40);
    const limpio = (v) => str(v).replace(/[<>"`\\]/g, "").slice(0, 120);
    const hoy = () => new Date().toISOString().slice(0, 10);
    const rid = () => Math.random().toString(36).slice(2, 6).toUpperCase();

    const mapEstado = (e) => {
      const s = str(e).toUpperCase();
      if (["EXITOSO", "COMPLETADO", "ENTREGADO"].includes(s)) return "EXITOSO";
      if (["RECHAZADO", "CANCELADO"].includes(s)) return "RECHAZADO";
      return "EN PROCESO";
    };
    const mapPago = (p, comp) => {
      const s = str(p).toUpperCase();
      if (s === "PAGADO") return "PAGADO";
      if (s === "NO PAGADO") return "NO PAGADO";
      return comp ? "PAGADO" : "NO PAGADO";
    };

    function limitado(clave, max = 15, ventanaMs = 600000) {
      const now = Date.now();
      const arr = (hits.get(clave) || []).filter(t => now - t < ventanaMs);
      arr.push(now);
      hits.set(clave, arr);
      if (hits.size > 5000) hits.clear();
      return arr.length > max;
    }

    // Vale la sesión de la página (a_…) o la clave, que es lo que manda la app del celular.
    async function esAdmin(data) {
      const h = request.headers.get("Authorization") || "";
      const dado = h.startsWith("Bearer ") ? h.slice(7).trim() : str(data && data.admin_token);
      if (!dado || dado.startsWith("s_")) return false; // s_ = pase de un socio
      return dado.startsWith("a_") && await sesionAdminBuena(env, dado) || claveAdminBuena(env, dado);
    }
    const noAuth = () => json({ success: false, error: "No autorizado" }, 401);

    // ---------- Socios inversionistas ----------
    // Entran con un pase de 4 horas que da zonagsmserver.com (tabla socios_pases, solo la huella). Lo que no esté en estas listas les responde 403.
    const SOCIO_VE = ["admin_check", "get_bold", "get_auto", "get_orders", "get_esim_orders", "get_rental_orders", "get_clients", "get_fuentes"];
    const SOCIO_HACE = ["auto_enviar", "servicio_online", "rentas_modo", "update_status", "update_esim_status", "update_rental_status", "deliver_esim", "deliver_rental"];
    async function socioActual() {
      const h = request.headers.get("Authorization") || "", t = h.startsWith("Bearer s_") ? h.slice(9).trim() : "";
      if (!/^[0-9a-f]{64}$/.test(t)) return null;
      const hash = [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(t)))].map(b => b.toString(16).padStart(2, "0")).join("");
      try { return await env.DB.prepare("SELECT socio_id, usuario, tope_cop, vence FROM socios_pases WHERE hash = ? AND vence > ?").bind(hash, Date.now()).first(); }
      catch (_) { return null; } // la tabla nace con el primer socio
    }
    const soloDueno = () => json({ success: false, error: "Solo el dueño puede hacer esto." }, 403);
    // El PIN es la llave del cliente: un socio no lo ve.
    const sinPin = (l) => socio ? (l || []).map(({ pin, ...x }) => x) : l;
    const anotarSocio = (accion, detalle) => env.DB.prepare("INSERT INTO socios_historial (socio_id, accion, detalle, ip, creado) VALUES (?, ?, ?, ?, ?)").bind(socio.socio_id, accion, str(detalle).slice(0, 300), ip, new Date().toISOString()).run();
    let socio = null;

    async function clienteValido(pin, celular) {
      if (!str(pin) || !str(celular)) return null;
      // El PIN protege el saldo del cliente. Todo va en un solo paso de la base: muchos intentos a la vez no se saltan el tope.
      await prepararPin(env);
      const p = str(pin), cel = str(celular), ahora = Date.now(), red = redDe(ip), num = cel.slice(0, 20);
      const claves = [["celular", "c:" + num]];
      if (ip !== "x") claves.push(["equipo", "e:" + red + "|" + num], ["ip", "i:" + red]);
      const res = await env.DB.batch([
        ...claves.map(([t, k]) => env.DB.prepare("SELECT n FROM pin_intentos WHERE k = ? AND vence > ? AND n >= ?").bind(k, ahora, TOPE_PIN[t][0])),
        ...claves.map(([t, k]) => env.DB.prepare(`INSERT INTO pin_intentos (k, n, vence) SELECT ?1, 1, ?2 WHERE NOT EXISTS (SELECT 1 FROM clientes WHERE pin = ?3 AND celular = ?4)
          ON CONFLICT(k) DO UPDATE SET n = CASE WHEN vence <= ?5 THEN 1 ELSE n + 1 END, vence = CASE WHEN vence <= ?5 THEN excluded.vence ELSE vence END WHERE vence <= ?5 OR n < ?6`)
          .bind(k, ahora + TOPE_PIN[t][1], p, cel, ahora, TOPE_PIN[t][0])),
        env.DB.prepare("SELECT * FROM clientes WHERE pin = ? AND celular = ?").bind(p, cel),
      ]);
      if (res.slice(0, claves.length).some(x => x.results.length)) throw new PinBloqueado();
      const c = res[res.length - 1].results[0] || null;
      if (c) visita(c.celular);
      return c;
    }

    // ---------- saldo a favor ----------
    const filas = async (q, ...b) => (await env.DB.prepare(q).bind(...b).all()).results || [];
    async function saldoDe(cel) {
      await prepararSaldo(env);
      return Number((await env.DB.prepare("SELECT " + SQL_SALDO + " AS n").bind(str(cel)).first()).n) || 0;
    }
    const netoDe = async (ref, tipo) => { await prepararSaldo(env); return Number((await env.DB.prepare("SELECT COALESCE(SUM(monto), 0) AS n FROM saldo_movs WHERE ref = ? AND tipo = ?").bind(str(ref), tipo).first()).n) || 0; };
    const usoDe = async (nro) => -(await netoDe(nro, "USO"));
    // Deja el total de un pedido (ref + tipo) en "objetivo". Es un solo paso: repetirlo no suma dos veces y el saldo nunca queda en negativo.
    async function fijarSaldo(cel, tipo, ref, objetivo, nota) {
      objetivo = Math.round(objetivo);
      const neto = await netoDe(ref, tipo), d = objetivo - neto;
      if (!d) return true;
      const r = await env.DB.prepare("INSERT INTO saldo_movs (celular, monto, tipo, ref, nota, creado) SELECT ?1, ?2, ?3, ?4, ?5, ?6 WHERE (SELECT COALESCE(SUM(monto), 0) FROM saldo_movs WHERE ref = ?4 AND tipo = ?3) = ?7 AND (?2 > 0 OR " + SQL_SALDO + " + ?2 >= 0)")
        .bind(str(cel), d, tipo, str(ref), str(nota).slice(0, 200), new Date().toISOString(), neto).run();
      return !!r.meta.changes || (await netoDe(ref, tipo)) === objetivo;
    }
    // Devuelve lo apartado de un pedido sin pagar. Si el pedido se rechazó, ese dinero ya volvió como ABONO: no se suma otra vez.
    const soltarUso = async (o, nota) => await netoDe(o.numero_orden, "ABONO") > 0 || fijarSaldo(o.celular, "USO", o.numero_orden, 0, nota);
    const esRechazado = (o) => !!o && mapEstado(o.estado) === "RECHAZADO";
    // Lo que le toca al cliente por un pedido: rechazado y pagado = todo; rechazado sin terminar de pagar = lo que puso con saldo.
    const abonoDe = async (o) => !esRechazado(o) ? 0 : str(o.pago).toLowerCase() === "pagado" ? num(o.precio) : await usoDe(o.numero_orden);
    // El pedido cambia de estado o de pago: el dinero pasa al saldo, o sale de él si ya no está rechazado. false = el cliente ya lo gastó.
    async function ajustarAbono(antes, ahora) {
      const a = Math.round(await abonoDe(antes)), b = Math.round(await abonoDe(ahora));
      if (a === b) return true;
      if (b < a && !await netoDe(ahora.numero_orden, "ABONO")) return true; // rechazados de antes de que existiera el saldo
      return fijarSaldo(ahora.celular, "ABONO", ahora.numero_orden, b, b > a ? "Pedido rechazado" : "El pedido ya no está rechazado");
    }
    const YA_GASTO = () => json({ success: false, error: "El cliente ya usó el saldo que le quedó de este pedido, así que no se puede quitar el rechazo." }, 409);
    // Saldo apartado en pedidos que el cliente no terminó de pagar en línea: vuelve a su saldo.
    async function liberarReservas(cel, minutos, soloNro) {
      await prepararBold(env); await prepararSaldo(env);
      for (const [pref, sv] of Object.entries(SERVICES)) {
        for (const o of await filas("SELECT *, " + SQL_USO + " FROM " + sv.table + " WHERE celular = ? AND bold_estado IN ('PENDIENTE', 'RECHAZADO')", str(cel))) {
          if (o.uso < 0 && o.bold_estado === "RECHAZADO") { await soltarUso(o, "No se terminó el pago"); continue; }
          if (!(o.uso < 0) || (soloNro && o.numero_orden !== soloNro)) continue;
          try { await soltarReserva(pref, o, minutos); } catch (e) { console.error("Reserva", o.numero_orden, e && e.message); }
        }
      }
    }
    async function soltarReserva(pref, o, minutos) {
      const x = await revisarPagoOrden(pref, o); // si ya pagó, aquí se confirma
      if (!x || x.bold_estado !== "PENDIENTE" || Date.now() - Date.parse(str(o.fecha).replace(" ", "T") + "Z") < minutos * 60000) return;
      const r = await env.DB.prepare("UPDATE " + SERVICES[pref].table + " SET bold_estado = 'RECHAZADO' WHERE numero_orden = ? AND bold_estado = 'PENDIENTE'").bind(o.numero_orden).run();
      if (r.meta.changes) await soltarUso(o, "No se terminó el pago");
    }
    // A cada pedido del cliente: cuánto pagó con saldo y cuánto le quedó a favor.
    async function conSaldo(cel, ordenes) {
      await prepararSaldo(env); await prepararAuto(env);
      const m = {}, por = {};
      const no = ordenes.filter(esRechazado).map(o => o.numero_orden);
      if (no.length) for (const x of await filas("SELECT numero_orden, rechazo FROM auto_pedidos WHERE rechazo <> '' AND numero_orden IN (SELECT value FROM json_each(?))", JSON.stringify(no))) por[x.numero_orden] = x.rechazo;
      for (const x of await filas("SELECT ref, tipo, SUM(monto) AS n FROM saldo_movs WHERE celular = ? AND tipo IN ('USO', 'ABONO') GROUP BY ref, tipo", str(cel))) m[x.tipo + x.ref] = x.n;
      return ordenes.map(o => ({ ...o, saldo_usado: -(m["USO" + o.numero_orden] || 0), saldo_abonado: m["ABONO" + o.numero_orden] || 0, motivo_rechazo: por[o.numero_orden] || "" }));
    }
    async function verSaldo(cel) {
      await liberarReservas(cel, 60);
      const apartado = [];
      for (const sv of Object.values(SERVICES)) for (const o of await filas("SELECT numero_orden, bold_url, " + SQL_USO + " FROM " + sv.table + " WHERE celular = ? AND bold_estado = 'PENDIENTE'", str(cel))) if (o.uso < 0) apartado.push({ numero_orden: o.numero_orden, monto: -o.uso, bold_url: o.bold_url || "" });
      return {
        saldo: await saldoDe(cel), apartado, medios: MEDIOS_DEVOLUCION,
        movimientos: await filas("SELECT monto, tipo, ref, nota, creado FROM saldo_movs WHERE celular = ? ORDER BY id DESC LIMIT 60", str(cel)),
        devoluciones: await filas("SELECT id, monto, medio, cuenta, estado, nota, comprobante_url, creado, resuelto FROM saldo_devoluciones WHERE celular = ? ORDER BY creado DESC LIMIT 20", str(cel)),
      };
    }
    const refDe = (pre, idem) => pre + (/^[0-9a-f-]{36}$/i.test(str(idem)) ? str(idem) : crypto.randomUUID()).replace(/-/g, "").slice(0, 10).toUpperCase();
    // Aparta el dinero y crea la devolución en una sola transacción. estado: PENDIENTE (la pidió el cliente) o PAGADA (el dueño ya la mandó).
    async function crearDevolucion(id, cel, monto, d, estado) {
      await prepararSaldo(env);
      const t = new Date().toISOString();
      const r = await env.DB.batch([
        env.DB.prepare("INSERT INTO saldo_movs (celular, monto, tipo, ref, nota, creado) SELECT ?1, ?2, 'DEVOLUCION', ?3, '', ?4 WHERE " + SQL_SALDO + " + ?2 >= 0 AND NOT EXISTS (SELECT 1 FROM saldo_movs WHERE ref = ?3) AND (?5 = 'PAGADA' OR NOT EXISTS (SELECT 1 FROM saldo_devoluciones WHERE celular = ?1 AND estado = 'PENDIENTE'))")
          .bind(str(cel), -monto, id, t, estado),
        env.DB.prepare("INSERT OR IGNORE INTO saldo_devoluciones (id, celular, monto, medio, cuenta, titular, estado, nota, comprobante_url, creado, resuelto) SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11 WHERE EXISTS (SELECT 1 FROM saldo_movs WHERE ref = ?1 AND celular = ?2)")
          .bind(id, str(cel), monto, d.medio || "", d.cuenta || "", d.titular || "", estado, d.nota || "", d.comprobante || null, t, estado === "PAGADA" ? t : null),
      ]);
      return !!r[0].meta.changes;
    }
    async function cancelarDevolucion(id, cel, nota) {
      await prepararSaldo(env);
      const t = new Date().toISOString();
      const r = await env.DB.batch([
        env.DB.prepare("UPDATE saldo_devoluciones SET estado = 'CANCELADA', nota = ?3, resuelto = ?4 WHERE id = ?1 AND estado = 'PENDIENTE' AND (?2 = '' OR celular = ?2)").bind(id, str(cel), nota, t),
        env.DB.prepare("INSERT INTO saldo_movs (celular, monto, tipo, ref, nota, creado) SELECT celular, monto, 'DEVOLUCION', id, 'La devolución se canceló', ?2 FROM saldo_devoluciones WHERE id = ?1 AND estado = 'CANCELADA' AND (SELECT SUM(monto) FROM saldo_movs WHERE ref = ?1) < 0").bind(id, t),
      ]);
      return !!r[0].meta.changes;
    }

    // Sube a ImgBB. Reintenta hasta 3 veces si ImgBB está caído (5xx, respuesta que no es JSON o error de red).
    async function subirImagen(dataUrl) {
      if (!dataUrl) return { url: null, error: "No se recibió imagen." };
      if (String(dataUrl).length > MAX_IMG_CHARS) return { url: null, error: "Imagen demasiado grande." };
      if (!env.IMGBB_API_KEY) return { url: null, error: "Falta IMGBB_API_KEY en el Worker." };
      const b64 = dataUrl.includes(",") ? dataUrl.split(",")[1] : dataUrl;
      const body = new URLSearchParams();
      body.append("image", b64);
      const cuerpo = body.toString();
      let ultimoError = "Error subiendo imagen.";
      for (let intento = 1; intento <= 3; intento++) {
        if (intento > 1) await esperar(1500 * (intento - 1));
        try {
          const r = await fetch("https://api.imgbb.com/1/upload?key=" + encodeURIComponent(str(env.IMGBB_API_KEY)), {
            method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: cuerpo,
          });
          const raw = await r.text();
          let d = null;
          try { d = JSON.parse(raw); } catch (_) {
            ultimoError = "Respuesta inválida de ImgBB (" + r.status + ")";
            continue;
          }
          if (d && d.success && d.data && d.data.url) return { url: d.data.url, error: null };
          ultimoError = "ImgBB rechazó la imagen (" + r.status + ")";
          if (r.status < 500) break; // rechazo real (formato, tamaño, clave): no sirve reintentar
        } catch (e) {
          ultimoError = "Error subiendo imagen: " + e.message;
        }
      }
      return { url: null, error: ultimoError };
    }

    async function avisoTelegram(mensaje, foto) {
      if (!env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_CHAT_ID) { console.error("Telegram sin configurar"); return; }
      try {
        const base = "https://api.telegram.org/bot" + env.TELEGRAM_BOT_TOKEN;
        const payload = foto
          ? { chat_id: env.TELEGRAM_CHAT_ID, photo: foto, caption: mensaje, parse_mode: "Markdown" }
          : { chat_id: env.TELEGRAM_CHAT_ID, text: mensaje, parse_mode: "Markdown" };
        const r = await fetch(base + (foto ? "/sendPhoto" : "/sendMessage"), {
          method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload),
        });
        if (!r.ok) console.error("Telegram:", r.status, await r.text());
      } catch (e) { console.error("Telegram red:", e); }
    }

    // ---------- pedidos automáticos ----------
    // Pone el pedido en la fila de compra. estado: COLA (sale solo) o APROBAR (espera al admin). Devuelve el estado, o "" si está apagado.
    async function encolar(pref, nro, estado, motivo) {
      await prepararAuto(env);
      const c = await env.DB.prepare("SELECT v FROM auto_config WHERE k = ?").bind("activo_" + pref).first();
      if (!c || c.v !== "1") return "";
      const t = new Date().toISOString();
      const r = await env.DB.prepare("INSERT OR IGNORE INTO auto_pedidos (numero_orden, seccion, estado, motivo, creado, actualizado) VALUES (?, ?, ?, ?, ?, ?)").bind(nro, pref, estado, motivo || "", t, t).run();
      if (!r.meta || !r.meta.changes) return "";
      if (estado === "COLA") await enProceso(pref, nro);
      return estado;
    }
    // eSIM de 1 que va a salir sola: si hay del mismo operador en inventario se entrega esa y no se compra. true si la entregó.
    async function esimDelInventario(pref, nro, como) {
      if (pref !== "ESIM") return false;
      const e = await entregarEsimAuto(nro);
      if (!e.entregada) return false;
      await prepararAuto(env);
      await env.DB.prepare("UPDATE auto_pedidos SET estado = 'LISTO', motivo = 'Entregada del inventario.', actualizado = ? WHERE numero_orden = ? AND estado NOT IN ('LISTO', 'MANUAL')").bind(new Date().toISOString(), nro).run();
      revisarVipDeOrden(SERVICES.ESIM, nro);
      const o = await env.DB.prepare("SELECT celular FROM ordenes_esim WHERE numero_orden = ?").bind(nro).first();
      enSegundoPlano((async () => {
        await avisoTelegram("📲 *eSIM entregada del inventario* (" + como + ")\n*Orden N°:* " + nro + "\nQuedan " + e.quedan + " " + e.operador + ".");
        if (o && o.celular) await enviarPush(env, o.celular, { tipo: "pedido", numero_orden: nro });
      })());
      return true;
    }
    const autoActivo = async (pref) => { await prepararAuto(env); const c = await env.DB.prepare("SELECT v FROM auto_config WHERE k = ?").bind("activo_" + pref).first(); return !!c && c.v === "1"; };
    const enProceso = (pref, nro) => env.DB.prepare("UPDATE " + SERVICES[pref].table + " SET estado = 'En Proceso' WHERE numero_orden = ? AND COALESCE(estado, 'Pendiente') = 'Pendiente'").bind(nro).run();
    // Lo que debe el cliente, contando el pedido que acaba de hacer.
    async function deudaDe(cel) {
      await prepararBold(env); await prepararSaldo(env);
      let n = 0;
      for (const sv of Object.values(SERVICES)) {
        const { results } = await env.DB.prepare("SELECT precio, " + SQL_USO + " FROM " + sv.table + " WHERE celular = ? AND LOWER(COALESCE(pago, '')) <> 'pagado' AND COALESCE(bold_estado, '') NOT IN ('PENDIENTE', 'RECHAZADO') AND UPPER(COALESCE(estado, '')) NOT IN ('RECHAZADO', 'CANCELADO')").bind(str(cel)).all();
        for (const o of results || []) n += num(o.precio) + o.uso;
      }
      return n;
    }
    // El admin atendió el pedido: ya no sale solo.
    async function quitarDeFila(nro) {
      await prepararAuto(env);
      await env.DB.prepare("UPDATE auto_pedidos SET estado = 'MANUAL', motivo = 'Lo atendiste tú.', actualizado = ? WHERE numero_orden = ? AND estado NOT IN ('LISTO', 'MANUAL')").bind(new Date().toISOString(), nro).run();
    }

    // ---------- sincronizar órdenes -> cuentas (por lotes) ----------
    async function sincronizarCuentas() {
      const { results: el } = await env.DB.prepare("SELECT external_key FROM cuentas_eliminados").all();
      const eliminados = new Set((el || []).map(x => x.external_key));
      const stmts = [];
      const sql = `INSERT OR IGNORE INTO cuentas_movimientos
        (id, external_key, origen, fecha, cliente, telefono, operador, detalle, costo, venta, moneda, usdt, estado, pagado)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 'COP', 0, ?, ?)`;
      for (const [pref, sv] of Object.entries(SERVICES)) {
        let rows = [];
        try { rows = (await env.DB.prepare("SELECT * FROM " + sv.table).all()).results || []; } catch (_) { continue; }
        for (const o of rows) {
          if (!o.numero_orden) continue;
          if (o.bold_estado === "PENDIENTE" || o.bold_estado === "RECHAZADO") continue; // aún sin pagar en Bold
          const key = pref + ":" + o.numero_orden;
          if (eliminados.has(key)) continue;
          stmts.push(env.DB.prepare(sql).bind(
            "CTA-" + o.numero_orden, key, sv.origen, o.fecha ? String(o.fecha).slice(0, 10) : hoy(),
            o.nombre || "Sin nombre", o.celular || "", sv.op(o), sv.det(o), num(o.precio),
            mapEstado(o.estado), mapPago(o.pago, o.comprobante_url)));
        }
      }
      for (let i = 0; i < stmts.length; i += 50) await env.DB.batch(stmts.slice(i, i + 50));
    }

    // ---------- pagos con Bold ----------
    const modoB = modoBold(env);
    // v4.0: el admin prende o apaga el cobro con Bold (auto_config bold_activo; sin fila = encendido).
    // modoB sigue sirviendo para confirmar los pagos que ya estaban en curso; modoBC decide si se cobra con Bold.
    let boldEncendido = true;
    if (modoB) {
      try {
        await prepararAuto(env);
        const r = await env.DB.prepare("SELECT v FROM auto_config WHERE k = 'bold_activo'").first();
        boldEncendido = !r || r.v !== "0";
      } catch (_) {}
    }
    const modoBC = boldEncendido ? modoB : "";
    // Interruptor de la llave (auto_config llave_activa; sin fila = encendida). Solo la esconde al pedir: si un cliente
    // ya transfirió y envía el comprobante después de apagarla, el pedido entra igual y espera al dueño.
    const llaveOn = async () => { try { const r = await env.DB.prepare("SELECT v FROM auto_config WHERE k = 'llave_activa'").first(); return !r || r.v !== "0"; } catch (_) { return true; } };
    // Recargo manual de Bold (% que el dueño pone en el admin). Se suma solo al cobro en línea con Bold.
    let boldRecargo = 0;
    if (modoB) {
      try { const r = await env.DB.prepare("SELECT v FROM auto_config WHERE k = 'bold_recargo'").first(); boldRecargo = Math.min(20, Math.max(0, num(r && r.v) || 0)); } catch (_) {}
    }
    // Clientes CEO: como el precio no deja ganancia, lo de Bold se les suma siempre (recargo CEO; si no lo ha puesto, el normal).
    let boldRecargoCeo = boldRecargo;
    if (modoB) {
      try { const r = await env.DB.prepare("SELECT v FROM auto_config WHERE k = 'bold_recargo_ceo'").first(); if (r) boldRecargoCeo = Math.min(20, Math.max(0, num(r.v) || 0)); } catch (_) {}
    }
    const recargoDe = (cli) => esCeoCli(cli) ? boldRecargoCeo : boldRecargo;
    const conRecargo = (v, pct = boldRecargo) => Math.round(v * (1 + pct / 100));
    const modo = modoBC;
    const enLista = (v, cli) => String(v || "").split(",").map(s => s.replace(/\D/g, "")).filter(Boolean).includes(str(cli.celular).replace(/\D/g, ""));
    // ¿Puede pagar en línea con Bold?
    function boldPermitido(cli) {
      if (modoBC === "produccion") return true;
      return modoBC === "pruebas" && !!cli && enLista(env.BOLD_CELULARES_PRUEBA, cli);
    }
    // Cómo puede pagar este cliente y con qué descuento (%).
    //   ahora:   descuento pagando en línea (null si no hay pago en línea para él)
    //   despues: descuento enviando el pedido sin pagar (null si no puede)
    function opcionesPago(cli) {
      const bold = boldPermitido(cli);
      const d = DESCUENTOS[nivelCliente(cli)];
      return {
        bold,
        ahora: bold ? d.ahora : null,
        // Sin pago en línea todos envían el pedido como antes (con o sin captura).
        despues: !bold || esConfianza(cli) ? d.despues : null,
      };
    }

    // Servicios completados y pagados del cliente (los que cuentan para el VIP).
    async function contarServicios(cel) {
      let n = 0;
      for (const sv of Object.values(SERVICES)) {
        const r = await env.DB.prepare("SELECT COUNT(*) AS n FROM " + sv.table +
          " WHERE celular = ? AND LOWER(COALESCE(pago, '')) = 'pagado' AND UPPER(COALESCE(estado, '')) IN ('EXITOSO', 'COMPLETADO', 'ENTREGADO')")
          .bind(str(cel)).first();
        n += (r && r.n) || 0;
      }
      return n;
    }

    // Si el cliente ya completó VIP_META servicios pagados, pasa a VIP solo (una vez) y se avisa.
    async function revisarVip(cel) {
      cel = str(cel);
      if (!cel) return;
      const c = await env.DB.prepare("SELECT * FROM clientes WHERE celular = ?").bind(cel).first();
      if (!c || esVipCli(c) || Number(c.vip_bloqueado) === 1) return;
      const n = await contarServicios(cel);
      if (n < VIP_META) return;
      const r = await env.DB.prepare("UPDATE clientes SET is_vip = 1, vip_desde = ? WHERE id = ? AND COALESCE(is_vip, 0) <> 1")
        .bind(new Date().toISOString(), c.id).run();
      if (!r.meta || !r.meta.changes) return;
      enSegundoPlano((async () => {
        await avisoTelegram("🎉 *NUEVO CLIENTE VIP*\n\n*Cliente:* " + (c.nombre || "") + "\n*Cel:* " + cel +
          "\nCompletó " + n + " servicios pagados y pasó a VIP solo.");
        await enviarPush(env, ADMIN_PUSH, { tipo: "admin_vip", cliente: c.nombre || "", servicios: String(n) });
        await enviarPush(env, cel, { tipo: "vip" });
      })());
      return true;
    }

    // Lo que la app y la web saben de la cuenta: nombre, VIP y cuánto le falta para ser VIP.
    // De paso revisa si ya le toca el VIP (así cuentan también los pedidos de antes).
    async function cuentaCliente(cli) {
      if (!esVipCli(cli) && await revisarVip(cli.celular)) cli.is_vip = 1;
      return {
        nombre: cli.nombre || "", is_vip: esVipCli(cli) ? 1 : 0, is_ceo: esCeoCli(cli) ? 1 : 0,
        servicios: await contarServicios(cli.celular), vip_meta: VIP_META, foto: await fotoDe(cli.celular),
      };
    }
    async function fotoDe(cel) {
      try { await prepararFotos(env); const f = await env.DB.prepare("SELECT k FROM fotos_cliente WHERE celular = ?").bind(str(cel)).first(); return urlFoto(url.origin + url.pathname, f && f.k); } catch (_) { return ""; }
    }
    // Revisa el VIP del dueño de un pedido sin hacer esperar a nadie.
    function revisarVipDeOrden(sv, nro) {
      enSegundoPlano((async () => {
        const o = await env.DB.prepare("SELECT celular FROM " + sv.table + " WHERE numero_orden = ?").bind(str(nro)).first();
        if (o && o.celular) await revisarVip(o.celular);
      })());
    }

    const boldHeaders = () => ({ "Authorization": "x-api-key " + str(env.BOLD_LLAVE_IDENTIDAD), "Content-Type": "application/json" });
    const VOLVER = { ORD: "https://registros.zonagsm.site/", ESIM: "https://esim.zonagsm.site/", RENT: "https://rentas.zonagsm.site/" };

    // Crea el link de pago de Bold del pedido. Bold devuelve al cliente a "volver" (solo páginas de zonagsm.site).
    async function crearLinkBold(nro, precio, descripcion, volver) {
      const pref = nro.split("-")[0];
      let destino = VOLVER[pref] || "https://zonagsm.site/";
      try {
        const u = new URL(volver);
        if (u.protocol === "https:" && (u.hostname === "zonagsm.site" || u.hostname.endsWith(".zonagsm.site"))) destino = u.origin + u.pathname;
      } catch (_) {}
      destino += "?pago=" + encodeURIComponent(nro);
      const desc = descripcion.replace(/https?:\/\/\S+/g, "").slice(0, 100);
      const r = await fetch(BOLD_API + "/online/link/v1", {
        method: "POST", headers: boldHeaders(),
        body: JSON.stringify({
          amount_type: "CLOSE",
          amount: { currency: "COP", total_amount: Math.round(precio), tip_amount: 0 },
          reference: nro, description: desc.length >= 2 ? desc : "Pedido " + nro, callback_url: destino,
        }),
      });
      const t = await r.text();
      let d = null;
      try { d = JSON.parse(t); } catch (_) {}
      const p = d && (d.payload || d);
      if (!r.ok || !p || !p.url) throw new Error("Bold " + r.status + ": " + t.slice(0, 300));
      return { link: str(p.payment_link), url: str(p.url) };
    }


    async function consultarLinkBold(link) {
      const r = await fetch(BOLD_API + "/online/link/v1/" + encodeURIComponent(link), { headers: boldHeaders() });
      const t = await r.text();
      let d = null;
      try { d = JSON.parse(t); } catch (_) {}
      if (!r.ok || !d) throw new Error("Bold consulta " + r.status + ": " + t.slice(0, 200));
      return d.payload || d;
    }

    // Busca el pedido por número de orden o por el link de Bold (en las 3 secciones).
    async function buscarOrdenBold(ref) {
      ref = str(ref);
      if (!ref) return null;
      for (const [pref, sv] of Object.entries(SERVICES)) {
        const o = await env.DB.prepare("SELECT * FROM " + sv.table + " WHERE numero_orden = ? OR bold_link = ?").bind(ref, ref).first();
        if (o) return { pref, o };
      }
      return null;
    }

    function textoServicio(pref, o) {
      return pref === "ORD" ? "NO REGISTRO " + str(o.operador)
        : pref === "ESIM" ? "E-SIM " + opEsim(o.operador) + " x" + (o.cantidad || 1)
        : str(o.tool) + " x" + (o.cantidad || 1);
    }

    // Entrega sola la siguiente eSIM del inventario (solo pedidos de 1 eSIM ya pagados).
    async function entregarEsimAuto(nro) {
      const o = await env.DB.prepare("SELECT * FROM ordenes_esim WHERE numero_orden = ?").bind(nro).first();
      if (!o) return { entregada: false, motivo: "sin pedido" };
      if (str(o.qr_url)) return { entregada: false, motivo: "ya entregada" };
      if ((parseInt(o.cantidad, 10) || 1) !== 1) return { entregada: false, motivo: "cantidad" };
      const op = opEsim(o.operador);
      const item = await env.DB.prepare(`UPDATE esim_inventario SET estado = 'ENTREGADA', numero_orden = ?, entregado = ?
        WHERE id = (SELECT id FROM esim_inventario WHERE operador = ? AND estado = 'DISPONIBLE' ORDER BY id LIMIT 1) RETURNING *`)
        .bind(nro, new Date().toISOString(), op).first();
      if (!item) return { entregada: false, motivo: "agotada", operador: op };
      await env.DB.prepare("UPDATE ordenes_esim SET qr_url = ?, numero_esim = ?, estado = 'Exitoso' WHERE numero_orden = ?")
        .bind(item.qr_url, item.numero || null, nro).run();
      await env.DB.prepare("UPDATE cuentas_movimientos SET estado = 'EXITOSO' WHERE external_key = ?").bind("ESIM:" + nro).run();
      const q = await env.DB.prepare("SELECT COUNT(*) AS n FROM esim_inventario WHERE operador = ? AND estado = 'DISPONIBLE'").bind(op).first();
      return { entregada: true, operador: op, quedan: q ? q.n : 0 };
    }

    function enSegundoPlano(promesa) {
      const p = promesa.catch(e => console.error("Segundo plano:", e));
      if (ctx && ctx.waitUntil) ctx.waitUntil(p);
    }

    // Marca el pedido como pagado (una sola vez), lo anota en Cuentas, entrega la eSIM si hay y avisa.
    async function confirmarPago(pref, nro, info) {
      const sv = SERVICES[pref];
      const o = await env.DB.prepare("SELECT * FROM " + sv.table + " WHERE numero_orden = ?").bind(nro).first();
      if (!o || o.bold_estado === "APROBADO" || o.bold_estado === "PRUEBA") return o;
      if (info.sandbox && modoB !== "pruebas") { console.error("Pago de prueba ignorado en producción:", nro); return o; }
      // Pago de mentira (modo pruebas): no se anota en Cuentas, no se entrega inventario ni se le compra al proveedor.
      if (info.sandbox) {
        const p = await env.DB.prepare("UPDATE " + sv.table + " SET pago = 'Prueba', estado = 'Cancelado', bold_estado = 'PRUEBA', bold_pago = ?, bold_metodo = ? WHERE numero_orden = ? AND COALESCE(bold_estado, '') NOT IN ('APROBADO', 'PRUEBA')")
          .bind(str(info.pagoId) || null, str(info.metodo) || null, nro).run();
        if (p.meta && p.meta.changes) enSegundoPlano(avisoTelegram("🧪 *Pago de PRUEBA aprobado* (" + (info.pasarela || "Bold") + ")\n*Orden N°:* " + nro + "\nEs plata de mentira: no se entregó ni se le compró nada al proveedor."));
        return await env.DB.prepare("SELECT * FROM " + sv.table + " WHERE numero_orden = ?").bind(nro).first();
      }
      // Lo que puso con saldo a favor no pasa por Bold. Si el saldo apartado ya se había soltado, se vuelve a tomar; si no alcanza, queda por revisar.
      const uso = await usoDe(nro), falta = Math.round(num(o.precio) - num(info.total));
      const completo = !(num(info.total) > 0 && num(info.total) + 1 < num(o.precio) - uso) ||
        (!!await env.DB.prepare("SELECT 1 FROM saldo_movs WHERE ref = ? AND tipo = 'USO'").bind(nro).first() && await fijarSaldo(o.celular, "USO", nro, -falta, "Pago del pedido"));
      if (!completo) {
        await env.DB.prepare("UPDATE " + sv.table + " SET bold_estado = 'REVISAR' WHERE numero_orden = ?").bind(nro).run();
        await avisoTelegram("⚠️ *Pago " + (info.pasarela || "Bold") + " por revisar*\n\n*Orden N°:* " + nro + "\n" + (info.pasarela || "Bold") + " dice $" + num(info.total) + " pero el pedido es $" + num(o.precio) + ". No se entregó nada.");
        return o;
      }
      const r = await env.DB.prepare("UPDATE " + sv.table + " SET pago = 'Pagado', bold_estado = 'APROBADO', bold_pago = ?, bold_metodo = ? WHERE numero_orden = ? AND COALESCE(bold_estado, '') <> 'APROBADO'")
        .bind(str(info.pagoId) || null, str(info.metodo) || null, nro).run();
      if (!r.meta || !r.meta.changes) return o; // otro aviso ya lo confirmó
      try { if (num(info.total) > 0) await env.DB.prepare("UPDATE " + sv.table + " SET bold_total = ? WHERE numero_orden = ?").bind(Math.round(num(info.total)), nro).run(); } catch (_) { /* tabla vieja: el libro usa el precio */ }
      const rechazada = esRechazado(await env.DB.prepare("SELECT estado FROM " + sv.table + " WHERE numero_orden = ?").bind(nro).first()); // pagó un pedido que ya estaba rechazado: no se compra, el dinero queda en su saldo
      if (rechazada) await ajustarAbono({ ...o, estado: "Rechazado" }, { ...o, estado: "Rechazado", pago: "Pagado" });

      await env.DB.prepare(`INSERT OR IGNORE INTO cuentas_movimientos
        (id, external_key, origen, fecha, cliente, telefono, operador, detalle, costo, venta, moneda, usdt, estado, pagado)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 'COP', 0, 'EN PROCESO', 'PAGADO')`).bind(
        "CTA-" + nro, pref + ":" + nro, sv.origen, hoy(), o.nombre || "Sin nombre", o.celular || "",
        sv.op(o), sv.det(o), num(o.precio)).run();
      await env.DB.prepare("UPDATE cuentas_movimientos SET pagado = 'PAGADO' WHERE external_key = ?").bind(pref + ":" + nro).run();
      // Pagado con Bold: en Cuentas esa plata entra a la cuenta Bold (si nadie puso otro método).
      try { await env.DB.prepare("UPDATE cuentas_movimientos SET metodo = 'Bold' WHERE external_key = ? AND COALESCE(metodo, '') = ''").bind(pref + ":" + nro).run(); } catch (_) { /* tabla vieja sin método */ }

      const entrega = pref === "ESIM" && !rechazada ? await entregarEsimAuto(nro) : null;
      if (entrega && entrega.entregada) revisarVipDeOrden(sv, nro);
      // Pagado de verdad y sin eSIM en inventario: lo compra solo.
      let auto = "";
      if (!rechazada && (!entrega || !entrega.entregada)) try { auto = await encolar(pref, nro, "COLA"); } catch (e) { console.error("Auto:", e && e.message); }
      const metodo = str(info.metodo).replace(/_/g, " ") || (info.pasarela || "Bold");
      const servicio = textoServicio(pref, o);
      let m = "✅ *PAGO CONFIRMADO (" + (info.pasarela || "Bold") + ")*\n\n*Orden N°:* " + nro + "\n*Cliente:* " + (o.nombre || "") + (Number(o.vip) ? " ⭐ VIP" : "") +
        "\n*Cel:* " + (o.celular || "") + "\n*Servicio:* " + servicio + (o.imei ? "\n*IMEI:* " + o.imei : "") +
        (o.sim_line ? "\n*Línea SIM:* " + o.sim_line : "") + "\n*Total:* " + o.precio + "\n*Pagó con:* " + metodo + (uso > 0 && num(info.total) > 0 ? " + $" + uso + " de saldo a favor" : "") + "\n" + (o.fuente ? "*Vino de:* " + o.fuente + "\n" : "");
      if (rechazada) m += "\n💰 El pedido estaba rechazado: el dinero quedó en el *saldo a favor* del cliente.";
      else if (entrega && entrega.entregada) m += "\n📲 *eSIM entregada sola.* Quedan " + entrega.quedan + " " + entrega.operador + ".";
      else if (auto) m += "\n🤖 Ya está pagado: *se procesa solo*.";
      else if (entrega && entrega.motivo === "agotada") m += "\n⚠️ No hay eSIM " + entrega.operador + " en inventario: *entrégala tú*.";
      else if (entrega && entrega.motivo === "cantidad") m += "\n⚠️ Son varias eSIM: *entrégalas tú*.";
      else m += "\n👉 Ya está pagado: *procésalo*.";
      enSegundoPlano((async () => {
        await avisoTelegram(m);
        await enviarPush(env, ADMIN_PUSH, {
          tipo: "admin_pedido", seccion: pref, numero_orden: nro, servicio, cliente: o.nombre || "",
          vip: "0", precio: o.precio, pago: "Pagado", comprobante: "0", bold: "1",
          entregada: entrega && entrega.entregada ? "1" : "0",
        });
        if (o.celular) await enviarPush(env, o.celular, { tipo: "pedido", numero_orden: nro });
      })());
      return await env.DB.prepare("SELECT * FROM " + sv.table + " WHERE numero_orden = ?").bind(nro).first();
    }

    // Pregunta a Bold cómo va el link del pedido; si ya está pagado lo confirma.
    async function revisarPagoOrden(pref, o, txId) {
      if (!o || o.bold_estado !== "PENDIENTE" || !o.bold_link) return o;
      if (String(o.bold_url || "").startsWith("https://checkout.wom")) return o; // pagos viejos de la otra pasarela: no se revisan
      if (!modoB) return o;
      const l = await consultarLinkBold(o.bold_link);
      const st = str(l.status).toUpperCase();
      if (st === "PAID") {
        return await confirmarPago(pref, o.numero_orden, { pagoId: l.transaction_id, metodo: l.payment_method, total: l.total, sandbox: !!l.is_sandbox });
      }
      if (st === "EXPIRED" || st === "CANCELLED") {
        await env.DB.prepare("UPDATE " + SERVICES[pref].table + " SET bold_estado = 'RECHAZADO' WHERE numero_orden = ?").bind(o.numero_orden).run();
        await soltarUso(o, "No se terminó el pago");
        return { ...o, bold_estado: "RECHAZADO" };
      }
      return o;
    }

    // Cancela un pedido que se empezó a pagar en línea y no se terminó (lo hace el cliente o el dueño). Antes le pregunta a Bold: si ya pagó, no se cancela.
    // Si alguien paga después con el enlace viejo, no se compra nada: el dinero queda en su saldo a favor.
    async function cancelarSinPago(pref, o) {
      const YA = json({ success: false, error: "Ese pedido ya está pagado: no se puede cancelar." }, 409);
      if (!["PENDIENTE", "RECHAZADO"].includes(o.bold_estado)) return str(o.pago).toLowerCase() === "pagado" ? YA : json({ success: false, error: "Ese pedido no está esperando un pago en línea." }, 409);
      await prepararBold(env); await prepararSaldo(env);
      let x;
      try { x = await revisarPagoOrden(pref, o); } catch (e) { console.error("Cancelar", o.numero_orden, e && e.message); return json({ success: false, error: "No pudimos confirmar con Bold si ya está pagado. Intenta en unos minutos." }, 503); }
      if (!["PENDIENTE", "RECHAZADO"].includes(x.bold_estado)) return YA;
      const r = await env.DB.prepare("UPDATE " + SERVICES[pref].table + " SET bold_estado = 'RECHAZADO', estado = 'Cancelado' WHERE numero_orden = ? AND bold_estado IN ('PENDIENTE', 'RECHAZADO') AND LOWER(COALESCE(pago, '')) <> 'pagado'").bind(o.numero_orden).run();
      if (!r.meta.changes) return YA;
      await soltarUso(o, "No se terminó el pago");
      return null;
    }

    // Por si un aviso de Bold no llegó: revisa los últimos pedidos que siguen esperando pago.
    async function conciliarPendientes() {
      if (!modoB) return;
      await prepararBold(env);
      for (const [pref, sv] of Object.entries(SERVICES)) {
        const { results } = await env.DB.prepare("SELECT * FROM " + sv.table + " WHERE bold_estado = 'PENDIENTE' ORDER BY id DESC LIMIT 5").all();
        for (const o of results || []) {
          try { if (await usoDe(o.numero_orden) > 0) await soltarReserva(pref, o, 60); else await revisarPagoOrden(pref, o); } catch (e) { console.error("Conciliar", o.numero_orden, e && e.message); }
        }
      }
    }

    // Entrega eSIM pagadas que esperaban inventario (después de cargar nuevas).
    async function entregarPendientesInventario(op) {
      const { results } = await env.DB.prepare("SELECT numero_orden, operador, celular FROM ordenes_esim WHERE bold_estado = 'APROBADO' AND (qr_url IS NULL OR qr_url = '') AND UPPER(COALESCE(estado, '')) NOT IN ('RECHAZADO', 'CANCELADO', 'EXITOSO', 'COMPLETADO', 'ENTREGADO') ORDER BY id LIMIT 20").all();
      let n = 0;
      for (const o of results || []) {
        if (opEsim(o.operador) !== op) continue;
        const e = await entregarEsimAuto(o.numero_orden);
        if (!e.entregada) { if (e.motivo === "agotada") break; continue; }
        n++;
        if (o.celular) enSegundoPlano(enviarPush(env, o.celular, { tipo: "pedido", numero_orden: o.numero_orden }));
        if (o.celular) enSegundoPlano(revisarVip(o.celular));
        enSegundoPlano(avisoTelegram("📲 *eSIM entregada sola* (estaba pagada esperando inventario)\n*Orden N°:* " + o.numero_orden));
      }
      return n;
    }

    // Aviso del webhook de Bold (ya validado). Se confirma preguntándole a Bold directamente.
    async function procesarEventoBold(ev, firmaConSecreta) {
      await prepararBold(env);
      const d = ev && ev.data || {};
      const tipo = str(ev && ev.type);
      const ref = str(d.metadata && d.metadata.reference);
      await env.DB.prepare("INSERT OR IGNORE INTO bold_eventos (id, tipo, referencia, recibido) VALUES (?, ?, ?, ?)")
        .bind(str(ev && ev.id) || str(d.payment_id) || crypto.randomUUID(), tipo, ref, new Date().toISOString()).run();
      if (tipo !== "SALE_APPROVED") return;
      const hit = await buscarOrdenBold(ref);
      if (!hit) { console.error("Bold: pago sin pedido", ref); return; }
      const info = { pagoId: d.payment_id, metodo: d.payment_method, total: d.amount && d.amount.total, sandbox: false };
      let ok = firmaConSecreta;
      if (hit.o.bold_link) {
        try {
          const l = await consultarLinkBold(hit.o.bold_link);
          info.sandbox = !!l.is_sandbox;
          if (str(l.status).toUpperCase() === "PAID") { ok = true; if (l.total) info.total = l.total; }
        } catch (e) { console.error("Bold consulta webhook:", e && e.message); }
      }
      if (ok) await confirmarPago(hit.pref, hit.o.numero_orden, info);
    }

    // ---------- crear orden (pública, solo clientes verificados) ----------
    async function crearOrden(pref, data) {
      const sv = SERVICES[pref];
      const cli = await clienteValido(data.pin, data.celular);
      if (!cli) return json({ success: false, error: "PIN o celular incorrectos." }, 401);
      if (limitado("ord:" + ip, 30, 600000)) return json({ success: false, error: "Demasiadas solicitudes. Intenta en unos minutos." }, 429);

      const esVip = esVipCli(cli);
      const cantidad = parseInt(data.cantidad, 10) || 1;
      if (cantidad < 1 || cantidad > MAX_CANTIDAD) return json({ success: false, error: "Cantidad inválida (1 a " + MAX_CANTIDAD + ")." }, 400);
      // Convertir chip a eSIM: una línea por pedido y con los datos del titular.
      let chip = null;
      if (pref === "ESIM" && claveServicio(pref, data) === "CHIP A ESIM") {
        if (cantidad !== 1) return json({ success: false, error: "Se convierte una línea por pedido." }, 400);
        chip = datosChip(data.dato);
        if (chip.error) return json({ success: false, error: chip.error }, 400);
      }

      // Pago con Bold: el pedido queda esperando el pago y se confirma solo (webhook / consulta a Bold).
      // Sin Bold: solo los clientes de confianza (o todos si el pago en línea está apagado) envían sin pagar.
      // Por llave: el cliente transfiere, sube el comprobante y el admin lo aprueba a mano (nunca sale solo).
      const usarBold = str(data.metodo_pago).toLowerCase() === "bold", porLlave = str(data.metodo_pago).toLowerCase() === "llave";
      const opc = opcionesPago(cli);
      if (usarBold && !opc.bold) return json({ success: false, error: "El pago en línea no está disponible ahora." }, 400);
      // Con saldo a favor: si alcanza se paga todo; si no, se aparta y el resto va por el pago de siempre.
      // La app Android todavía no trae la casilla «Usar mi saldo»: si el pedido llega de la app sin decir nada, el saldo se usa solo.
      // Cuando la app mande usar_saldo (true o false), manda ella.
      const quiereSaldo = data.usar_saldo === true || (canal === "A" && data.usar_saldo === undefined);
      if (quiereSaldo) await liberarReservas(cli.celular, 0);
      const saldo = quiereSaldo ? await saldoDe(cli.celular) : 0;
      if (porLlave && !data.comprobanteBase64) return json({ success: false, error: "Falta la foto del comprobante." }, 400);
      if (!usarBold && !porLlave && opc.despues === null && saldo <= 0) {
        return json({ success: false, error: "Este pedido se paga en línea. Actualiza la página (o la app) e intenta de nuevo." }, 400);
      }
      if (usarBold) await prepararBold(env);
      const descuento = usarBold || ((porLlave || saldo > 0) && opc.ahora !== null) ? opc.ahora : opc.despues;
      const pagaDespues = !usarBold && !porLlave && opc.bold; // cliente de confianza que paga luego

      const calc = await calcularPrecio(env, pref, data, descuento, cantidad), visto = Math.round(num(data.visto)) || 0;
      if (calc.error) return json({ success: false, error: calc.error }, 400);
      // Descuento del dueño: paga lo menor entre su descuento de cliente y este (no se suman).
      const reb = await rebajas(env), unidad = reb && reb[pref][claveServicio(pref, data)];
      if (unidad && unidad * cantidad < calc.precio) { calc.precio = unidad * cantidad; calc.alza = false; }
      // CEO: precio del proveedor (sin alzas pendientes ni tolerancia de la app).
      if (esCeoCli(cli)) {
        const u = (await preciosCeo(env))[pref][claveServicio(pref, data)];
        if (u) { calc.precio = pref === "ORD" ? u : u * cantidad; calc.alza = false; }
      }
      // La app trae los precios fijos. Si la subida es pequeña se le respeta el precio que vio; si es grande, se le manda a la web.
      let enApp = null;
      if (calc.alza && !okOrigin && !visto) { const a = await calcularPrecio(env, pref, data, descuento, cantidad, false); if (a.precio >= calc.precio * 0.85) enApp = a; }
      if (enApp) calc.precio = enApp.precio;
      else if (calc.alza && !okOrigin && !visto) return json({ success: false, error: "El precio de este servicio subió. Haz el pedido en " + VOLVER[pref].replace("https://", "").replace("/", "") + " para ver el precio nuevo." }, 409);
      const precio = calc.precio;
      // Lo que el cliente vio en pantalla. Si ya cuesta más (se acabó el descuento o subió), se le avisa antes de cobrar. 3 % de margen por el dólar.
      if (visto > 0 && precio > visto * 1.03) return json({ success: false, error: "El precio de este servicio cambió. Vuelve a abrir la página para ver el nuevo." }, 409);
      if (calc.duracion) data.duracion = calc.duracion;
      const conTodo = saldo > 0 && saldo >= precio;
      let usar = Math.min(saldo, Math.round(precio));
      if (!conTodo && !usarBold && !porLlave && opc.despues === null) return json({ success: false, error: "Tu saldo no alcanza para este pedido. Paga el resto en línea." }, 400);
      if (!conTodo && usarBold && usar > 0 && precio - usar < 1000) usar = Math.max(0, precio - 1000); // Bold no cobra menos de $1.000
      const numeroOrden = pref + "-" + rid();
      const nombre = limpio(cli.nombre || data.nombre);

      let comprobante = null;
      if (!usarBold && !conTodo && data.comprobanteBase64) comprobante = (await subirImagen(data.comprobanteBase64)).url;
      if (porLlave && !conTodo && !comprobante) return json({ success: false, error: "No se pudo subir el comprobante. Intenta de nuevo: el pedido no se ha creado." }, 502);
      // Nadie se marca "Pagado" solo: con captura el admin la revisa; con Bold se confirma con Bold.
      const pago = "No Pagado";

      let insert, extra;
      if (pref === "ORD") {
        insert = env.DB.prepare("INSERT INTO ordenes (numero_orden, nombre, celular, pin, operador, sim_line, imei, precio, comprobante_url, pago) VALUES (?,?,?,?,?,?,?,?,?,?)")
          .bind(numeroOrden, nombre, cli.celular, cli.pin, limpio(data.operador), limpio(data.simLine), limpio(data.imei), precio, comprobante, pago);
        extra = "*Servicio:* No Registro " + str(data.operador) + "\n" + (data.simLine ? "*Línea SIM:* " + str(data.simLine) + "\n" : "") + "*IMEI:* " + str(data.imei) + "\n";
      } else if (pref === "ESIM") {
        await prepararBold(env);
        insert = env.DB.prepare("INSERT INTO ordenes_esim (numero_orden, nombre, celular, pin, operador, cantidad, precio, comprobante_url, pago, dato) VALUES (?,?,?,?,?,?,?,?,?,?)")
          .bind(numeroOrden, nombre, cli.celular, cli.pin, limpio(data.operador), cantidad, precio, comprobante, pago, chip ? chip.dato : null);
        extra = chip ? "*Servicio:* Convertir chip a eSIM\n" + chip.dato.split(" | ").map((v, i) => "*" + CHIP_DATOS[i] + ":* " + v).join("\n") + "\n" : "*Operador:* " + str(data.operador) + "\n*Cantidad:* " + cantidad + "\n";
      } else {
        insert = env.DB.prepare("INSERT INTO ordenes_rentas (numero_orden, nombre, celular, pin, tool, duracion, cantidad, precio, comprobante_url, pago, dato) VALUES (?,?,?,?,?,?,?,?,?,?,?)")
          .bind(numeroOrden, nombre, cli.celular, cli.pin, limpio(data.tool), limpio(data.duracion), cantidad, precio, comprobante, pago, limpio(data.dato) || null);
        extra = "*Tool:* " + str(data.tool) + (data.duracion ? " (" + str(data.duracion) + ")" : "") + "\n*Cantidad:* " + cantidad + "\n";
      }
      if (usar > 0 && !await fijarSaldo(cli.celular, "USO", numeroOrden, -usar, "Pago del pedido")) return json({ success: false, error: "Tu saldo cambió. Actualiza la página e intenta de nuevo." }, 409);
      try { await insert.run(); } catch (e) { if (usar > 0) await fijarSaldo(cli.celular, "USO", numeroOrden, 0, "El pedido no se creó"); throw e; }
      if (canal) enSegundoPlano(prepararVisitas(env).then(() => env.DB.prepare("INSERT OR IGNORE INTO orden_canal (numero_orden, canal) VALUES (?, ?)").bind(numeroOrden, canal).run()));
      const fuente = fuenteDe(data.fuente);
      if (fuente) await env.DB.prepare("UPDATE " + sv.table + " SET fuente = ? WHERE numero_orden = ?").bind(fuente, numeroOrden).run();

      if (conTodo) {
        await prepararBold(env);
        await confirmarPago(pref, numeroOrden, { pasarela: "Saldo a favor", metodo: "SALDO A FAVOR" });
        return json({ success: true, numero_orden: numeroOrden, pago: "Pagado", precio, vip: esVip, descuento, saldo_usado: usar, pagado_saldo: true });
      }
      if (usarBold) {
        // Aún no se avisa al admin ni se anota en Cuentas: eso pasa cuando Bold confirma el pago.
        const desc = (pref === "ORD" ? "No Registro " + str(data.operador)
          : pref === "ESIM" ? "E-SIM " + opEsim(data.operador) + " x" + cantidad
          : "Renta " + str(data.tool) + " x" + cantidad) + " · " + numeroOrden;
        try {
          const rec = recargoDe(cli), l = await crearLinkBold(numeroOrden, conRecargo(precio - usar, rec), desc, str(data.volver));
          await env.DB.prepare("UPDATE " + sv.table + " SET bold_estado = 'PENDIENTE', bold_link = ?, bold_url = ? WHERE numero_orden = ?")
            .bind(l.link, l.url, numeroOrden).run();
          return json({ success: true, numero_orden: numeroOrden, pago, precio, vip: esVip, descuento, saldo_usado: usar, pago_url: l.url, bold_recargo: rec, bold_total: conRecargo(precio - usar, rec) });
        } catch (e) {
          console.error("Pago en línea:", e && e.message);
          await env.DB.prepare("DELETE FROM " + sv.table + " WHERE numero_orden = ?").bind(numeroOrden).run();
          if (usar > 0) await fijarSaldo(cli.celular, "USO", numeroOrden, 0, "No se pudo abrir el pago");
          return json({ success: false, error: "No se pudo abrir el pago en línea. Intenta de nuevo en un momento." }, 502);
        }
      }

      const fila = { numero_orden: numeroOrden, imei: str(data.imei), cantidad, duracion: str(data.duracion),
                     operador: str(data.operador), tool: str(data.tool) };
      await env.DB.prepare(`INSERT OR IGNORE INTO cuentas_movimientos
        (id, external_key, origen, fecha, cliente, telefono, operador, detalle, costo, venta, moneda, usdt, estado, pagado)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 'COP', 0, 'EN PROCESO', ?)`).bind(
        "CTA-" + numeroOrden, pref + ":" + numeroOrden, sv.origen, hoy(), nombre, cli.celular,
        sv.op(fila), sv.det(fila), precio, pago.toUpperCase()).run();

      // Fiado dentro del cupo sale solo; fuera del cupo o con captura espera al admin.
      let auto = "", deuda = 0;
      try {
        if (porLlave) auto = await encolar(pref, numeroOrden, "APROBAR", "Pago por llave: revisa el comprobante.");
        else if (esConfianza(cli)) {
          deuda = await deudaDe(cli.celular);
          if (deuda <= CUPO_FIADO && await autoActivo(pref) && await esimDelInventario(pref, numeroOrden, "fiado")) auto = "INVENTARIO";
          else auto = await encolar(pref, numeroOrden, deuda <= CUPO_FIADO ? "COLA" : "APROBAR", deuda <= CUPO_FIADO ? "" : "Fiado: con este pedido debe $" + Math.round(deuda) + " y el cupo es $" + CUPO_FIADO + ".");
        } else auto = await encolar(pref, numeroOrden, "APROBAR", comprobante ? "Revisa la captura del pago." : "Pedido sin pagar.");
      } catch (e) { console.error("Auto:", e && e.message); }

      let m = (porLlave ? "🔑 *PAGO POR LLAVE: REVISA Y APRUEBA*\n" : "") + "🚨 *NUEVA SOLICITUD (" + sv.origen + ")* 🚨\n\n*Orden N°:* " + numeroOrden +
        "\n*Cliente:* " + nombre + (esCeoCli(cli) ? " 👑 CEO" : esVip ? " ⭐ VIP" : "") + "\n*Cel:* " + cli.celular + "\n" + extra +
        "*Total:* " + precio + (descuento ? " (-" + descuento + "%)" : "") + "\n*Pago:* " + pago +
        (pagaDespues ? " (paga después)" : porLlave ? " (dice que pagó por llave: revisa el comprobante)" : "") + "\n" + (usar > 0 ? "*Usó saldo a favor:* $" + usar + " · *falta* $" + (precio - usar) + "\n" : "") + (fuente ? "*Vino de:* " + fuente + "\n" : "");
      if (auto) m += auto === "INVENTARIO" ? "📲 *eSIM entregada del inventario* (fiado).\n" : auto === "COLA" ? "🤖 *Se procesa solo* (fiado).\n" : "✋ *Espera tu aprobación* en el Admin.\n";
      if (comprobante) m += "*Comprobante:* [Ver Foto](" + comprobante + ")";
      await avisoTelegram(m, comprobante);

      // Aviso a la app Admin (aunque esté cerrada)
      const servicio = (porLlave ? "🔑 PAGO POR LLAVE · " : "") + (pref === "ORD" ? "NO REGISTRO " + str(data.operador)
        : pref === "ESIM" ? "E-SIM " + str(data.operador) + " x" + cantidad
        : str(data.tool) + " x" + cantidad);
      const tareaAdmin = enviarPush(env, ADMIN_PUSH, {
        tipo: "admin_pedido", seccion: pref, numero_orden: numeroOrden, servicio, cliente: nombre,
        vip: esVip ? "1" : "0", precio, pago, comprobante: comprobante ? "1" : "0", despues: pagaDespues ? "1" : "0",
        // v3.9: datos para la pantalla completa de la app Admin (Pedir / Rechazar)
        celular: cli.celular, imei: str(data.imei).slice(0, 20), dato: str(data.dato).slice(0, 200),
        comprobante_url: comprobante && comprobante.length < 600 ? comprobante : "",
        aprobar: auto === "APROBAR" ? "1" : "0", auto: auto || "",
        proveedor: auto ? (pref === "RENT" ? "HeartUnlocks" : "Punto Digital") : "",
      }).catch(e => console.error("Push admin:", e));
      if (ctx && ctx.waitUntil) ctx.waitUntil(tareaAdmin);

      return json({ success: true, numero_orden: numeroOrden, pago, precio, vip: esVip, descuento, saldo_usado: usar });
    }

    // Avisa al cliente (push) que su pedido cambió, sin hacer esperar al admin.
    function avisarCambio(sv, nro) {
      const tarea = (async () => {
        const o = await env.DB.prepare("SELECT celular FROM " + sv.table + " WHERE numero_orden = ?").bind(nro).first();
        if (o && o.celular) await enviarPush(env, o.celular, { tipo: "pedido", numero_orden: nro });
      })().catch(e => console.error("Push:", e));
      if (ctx && ctx.waitUntil) ctx.waitUntil(tarea);
    }

    // ---------- acciones de admin sobre órdenes ----------
    async function accionAdmin(action, data) {
      const r = await accionAdminSinAviso(action, data);
      const [pref, tipo] = ADMIN_ACTIONS[action];
      if (tipo !== "delete" && r.status === 200) {
        avisarCambio(SERVICES[pref], str(data.numero_orden));
        revisarVipDeOrden(SERVICES[pref], str(data.numero_orden));
      }
      return r;
    }

    // El proveedor rechazó el pedido: se rechaza, el dinero vuelve al saldo del cliente y queda el motivo. Todo junto o nada,
    // y solo si el admin no lo atendió mientras tanto (repetirlo no devuelve dos veces).
    async function rechazarSolo(nro, texto) {
      const pref = nro.split("-")[0], sv = SERVICES[pref];
      if (!sv) return json({ success: false, error: "Pedido no válido" }, 400);
      await prepararSaldo(env); await prepararAuto(env);
      const o = await env.DB.prepare("SELECT * FROM " + sv.table + " WHERE numero_orden = ?").bind(nro).first();
      if (!o) return json({ success: false, error: "Pedido no encontrado." }, 404);
      const t = new Date().toISOString(), motivo = motivoRechazo(texto), favor = Math.round(await abonoDe({ ...o, estado: "Rechazado" }));
      const si = " AND EXISTS (SELECT 1 FROM auto_pedidos z WHERE z.numero_orden = ?1 AND z.estado = 'EN_PROCESO')", T = (q, ...v) => env.DB.prepare(q).bind(nro, ...v);
      const l = await env.DB.batch([
        T("INSERT INTO saldo_movs (celular, monto, tipo, ref, nota, creado) SELECT ?2, ?3, 'ABONO', ?1, 'Pedido rechazado', ?4 WHERE ?3 > 0 AND (SELECT COALESCE(SUM(monto), 0) FROM saldo_movs WHERE ref = ?1 AND tipo = 'ABONO') = 0" + si, str(o.celular), favor, t),
        T("UPDATE " + sv.table + " SET estado = 'Rechazado' WHERE numero_orden = ?1" + si),
        T("UPDATE cuentas_movimientos SET estado = 'RECHAZADO' WHERE external_key = ?2" + si, pref + ":" + nro),
        T("UPDATE auto_pedidos SET estado = 'MANUAL', rechazo = ?2, motivo = ?3, actualizado = ?4 WHERE numero_orden = ?1 AND estado = 'EN_PROCESO'", motivo, ("El proveedor lo rechazó: " + (texto || "sin motivo") + ". Se rechazó solo" + (favor > 0 ? " y $" + favor.toLocaleString("es-CO") + " volvieron al saldo del cliente." : ".")).slice(0, 600), t),
      ]);
      if (l[3].meta.changes) {
        avisarCambio(sv, nro); revisarVipDeOrden(sv, nro);
        enSegundoPlano(avisoTelegram("❌ *Pedido rechazado por el proveedor*\n*Orden N°:* " + nro + "\n*Motivo:* " + (texto || "sin motivo").replace(/[*_`\[\]]/g, " ").slice(0, 300) + "\n" + (favor > 0 ? "💰 $" + favor.toLocaleString("es-CO") + " volvieron al saldo del cliente." : "No había pago que devolver.") + "\nEl cliente ya ve el rechazo y el motivo."));
      }
      return json({ success: true, hecho: !!l[3].meta.changes });
    }

    async function accionAdminSinAviso(action, data) {
      const [pref, tipo] = ADMIN_ACTIONS[action];
      const sv = SERVICES[pref];
      const nro = str(data.numero_orden);
      const key = pref + ":" + nro;
      if (!nro) return json({ success: false, error: "numero_orden requerido" }, 400);

      const antes = await env.DB.prepare("SELECT * FROM " + sv.table + " WHERE numero_orden = ?").bind(nro).first();
      if (antes) {
        const ahora = tipo === "status" ? { ...antes, estado: str(data.estado) } : tipo === "payment" ? { ...antes, pago: data.pago === "Pagado" ? "Pagado" : "No Pagado" } : tipo === "deliver" ? { ...antes, estado: str(data.estado) || "Exitoso" } : antes;
        // Rechazar algo ya entregado le devuelve el dinero al cliente: lo decide el dueño.
        if (socio && mapEstado(antes.estado) === "EXITOSO" && esRechazado(ahora)) return json({ success: false, error: "Este pedido ya se entregó: solo el dueño lo puede rechazar." }, 403);
        if (!await ajustarAbono(antes, ahora)) return YA_GASTO();
        if (tipo === "delete" && !esRechazado(antes) && str(antes.pago).toLowerCase() !== "pagado") await fijarSaldo(antes.celular, "USO", nro, 0, "El pedido se eliminó");
      }

      // El proveedor ya lo había rechazado y el admin lo confirma: el cliente ve el motivo.
      if (tipo === "status" && mapEstado(data.estado) === "RECHAZADO") {
        await prepararAuto(env);
        const a = await env.DB.prepare("SELECT respuesta FROM auto_pedidos WHERE numero_orden = ? AND estado = 'REVISAR' AND motivo LIKE '%lo rechazó%'").bind(nro).first();
        if (a) await env.DB.prepare("UPDATE auto_pedidos SET rechazo = ? WHERE numero_orden = ?").bind(motivoRechazo(a.respuesta), nro).run();
      }
      if (tipo === "delete" || tipo === "deliver" || (tipo === "status" && mapEstado(data.estado) !== "EN PROCESO")) await quitarDeFila(nro);
      if (tipo === "status") {
        await env.DB.prepare("UPDATE " + sv.table + " SET estado = ? WHERE numero_orden = ?").bind(str(data.estado), nro).run();
        await env.DB.prepare("UPDATE cuentas_movimientos SET estado = ? WHERE external_key = ?").bind(mapEstado(data.estado), key).run();
        return json({ success: true });
      }
      if (tipo === "payment") {
        const p = data.pago === "Pagado" ? "Pagado" : "No Pagado";
        await env.DB.prepare("UPDATE " + sv.table + " SET pago = ? WHERE numero_orden = ?").bind(p, nro).run();
        await env.DB.prepare("UPDATE cuentas_movimientos SET pagado = ? WHERE external_key = ?").bind(p.toUpperCase(), key).run();
        // El admin confirmó el pago: lo que esperaba aprobación sale solo.
        if (p === "Pagado") {
          await prepararAuto(env);
          const espera = await env.DB.prepare("SELECT 1 FROM auto_pedidos WHERE numero_orden = ? AND estado = 'APROBAR'").bind(nro).first();
          if (espera && await esimDelInventario(pref, nro, "lo marcaste Pagado")) return json({ success: true, numero_orden: nro, pago: p, inventario: true });
          const a = await env.DB.prepare("UPDATE auto_pedidos SET estado = 'COLA', motivo = '', actualizado = ? WHERE numero_orden = ? AND estado = 'APROBAR'").bind(new Date().toISOString(), nro).run();
          if (a.meta && a.meta.changes) await enProceso(pref, nro);
        }
        return json({ success: true, numero_orden: nro, pago: p });
      }
      if (tipo === "delete") {
        await env.DB.prepare("INSERT OR IGNORE INTO cuentas_eliminados (external_key) VALUES (?)").bind(key).run();
        await env.DB.prepare("DELETE FROM " + sv.table + " WHERE numero_orden = ?").bind(nro).run();
        await env.DB.prepare("DELETE FROM cuentas_movimientos WHERE external_key = ?").bind(key).run();
        return json({ success: true });
      }
      // deliver
      const estado = str(data.estado) || "Exitoso";
      if (pref === "ESIM") {
        let qr = null;
        let qrEnBase = false;
        if (data.qrBase64) {
          const s = await subirImagen(data.qrBase64);
          if (s.url) qr = s.url;
          else {
            // ImgBB caído: guardar el QR dentro de la base para no perder la entrega
            const dataUrl = String(data.qrBase64);
            if (!dataUrl.startsWith("data:image/") || dataUrl.length > MAX_QR_EN_DB) return json({ success: false, error: s.error }, 500);
            qr = dataUrl;
            qrEnBase = true;
          }
        } else qr = str(data.qr_url) || null;
        const numEsim = str(data.numero_esim) || null;
        await env.DB.prepare("UPDATE ordenes_esim SET qr_url = ?, numero_esim = ?, estado = ? WHERE numero_orden = ?")
          .bind(qr, numEsim, estado, nro).run();
        await env.DB.prepare("UPDATE cuentas_movimientos SET estado = ? WHERE external_key = ?").bind(mapEstado(estado), key).run();
        return json({ success: true, numero_orden: nro, qr_url: qr, numero_esim: numEsim, estado, qr_en_base: qrEnBase });
      }
      const cred = str(data.credenciales) || null;
      await env.DB.prepare("UPDATE ordenes_rentas SET credenciales = ?, estado = ? WHERE numero_orden = ?").bind(cred, estado, nro).run();
      await env.DB.prepare("UPDATE cuentas_movimientos SET estado = ? WHERE external_key = ?").bind(mapEstado(estado), key).run();
      return json({ success: true, numero_orden: nro, credenciales: cred, estado });
    }

    // ---------- cuentas (admin) ----------
    function camposMov(d) {
      return {
        origen: str(d.origen) || "SERVICIO", fecha: str(d.fecha) || hoy(), cliente: str(d.cliente), telefono: str(d.telefono),
        operador: str(d.operador), detalle: str(d.detalle), costo: num(d.costo), venta: num(d.venta),
        moneda: str(d.moneda).toUpperCase() === "USDT" ? "USDT" : "COP", usdt: num(d.usdt),
        estado: mapEstado(d.estado), pagado: mapPago(d.pagado, null),
      };
    }
    // Campos que la página de Cuentas puede guardar en un movimiento (solo los que vienen si parcial = true)
    const COLS_CUENTA = { origen: "o", fecha: "f", cliente: "t", telefono: "t", operador: "t", detalle: "t", costo: "n", venta: "n",
      moneda: "m", usdt: "n", estado: "e", pagado: "p", proveedor: "t", pagado_prov: "p", cantidad: "n", metodo: "t" };
    function camposCuenta(d, parcial) {
      const out = {};
      for (const [k, tipo] of Object.entries(COLS_CUENTA)) {
        if (parcial && !(k in d)) continue;
        const v = d[k];
        out[k] = tipo === "n" ? num(v)
          : tipo === "e" ? mapEstado(v)
          : tipo === "p" ? (k === "pagado_prov" && !str(v) ? "" : mapPago(v, null))
          : tipo === "m" ? (str(v).toUpperCase() === "USDT" ? "USDT" : "COP")
          : tipo === "o" ? (["NO REGISTRO", "E-SIM", "RENTA", "SERVICIO"].includes(str(v).toUpperCase()) ? str(v).toUpperCase() : "SERVICIO")
          : tipo === "f" ? (/^\d{4}-\d{2}-\d{2}$/.test(str(v)) ? str(v) : hoy())
          : str(v).slice(0, 300);
      }
      return out;
    }
    const SET_MOV ="origen=?, fecha=?, cliente=?, telefono=?, operador=?, detalle=?, costo=?, venta=?, moneda=?, usdt=?, estado=?, pagado=?";
    const valsMov = (c) => [c.origen, c.fecha, c.cliente, c.telefono, c.operador, c.detalle, c.costo, c.venta, c.moneda, c.usdt, c.estado, c.pagado];

    async function borrarMov(id) {
      const row = await env.DB.prepare("SELECT external_key FROM cuentas_movimientos WHERE id = ?").bind(id).first();
      if (row && row.external_key) await env.DB.prepare("INSERT OR IGNORE INTO cuentas_eliminados (external_key) VALUES (?)").bind(row.external_key).run();
      await env.DB.prepare("DELETE FROM cuentas_movimientos WHERE id = ?").bind(id).run();
    }

    // ---------- Asistente IA de la página de Cuentas ----------
    // La IA NO guarda nada: devuelve una lista de acciones exactas que la página muestra para confirmar.
    async function asistenteCuentas(data) {
      const mensaje = str(data.mensaje).slice(0, 3000);
      if (!mensaje) return json({ success: false, error: "Escribe una orden." }, 400);
      const contexto = str(data.contexto);
      const historial = Array.isArray(data.historial) ? data.historial.slice(-10) : [];
      const base = SISTEMA_ASISTENTE.split("{HOY}").join(/^\d{4}-\d{2}-\d{2}$/.test(str(data.hoy)) ? str(data.hoy) : hoy());
      // Instrucciones + datos de Cuentas, recortando los datos al tamaño que acepta cada IA
      const sistema = (max) => base + "\n\nDATOS ACTUALES DE CUENTAS (JSON" +
        (contexto.length > max ? ", RECORTADO: si no ves algo, dilo y pide más detalle" : "") + "):\n" + contexto.slice(0, max);
      const turnos = historial.map(h => ({ user: h.rol === "usuario", texto: str(h.texto).slice(0, 4000) }))
        .concat([{ user: true, texto: mensaje }]);
      const errores = [];
      const inicio = Date.now();
      let incompleta = null;

      // Gemini (ve todas las cuentas), luego NVIDIA y Groq. En cada una, el modelo que respondió la última vez va primero.
      for (const p of proveedoresIA(env)) {
        if (!p.key) continue;
        const sys = sistema(p.max);
        for (const modelo of (await ordenModelos(env, p)).slice(0, 2)) {
          const queda = 170000 - (Date.now() - inicio);
          if (queda < 12000) break;
          const r = await llamarIA(p, modelo, sys, turnos, Math.min(45000, queda));
          const res = r.ok ? leerRespuestaIA(r.texto) : null;
          const falta = res ? accionesIncompletas(res.acciones) : "";
          if (res && falta) {   // entendió pero mandó la acción a medias: se pide a otro modelo
            incompleta = incompleta || { modelo: p.nombre === "Gemini" ? modelo : modelo.split("/").pop() + " (" + p.nombre + ")", res };
            errores.push(p.nombre + " " + modelo.split("/").pop() + ": " + falta);
            continue;
          }
          if (res) {
            await anotarModelo(env, p.nombre, modelo, true);
            return json({ success: true, modelo: p.nombre === "Gemini" ? modelo : modelo.split("/").pop() + " (" + p.nombre + ")", avisos: errores, ...res });
          }
          errores.push(p.nombre + " " + modelo.split("/").pop() + ": " + (r.ok ? "respuesta ilegible" : r.detalle));
          if (!r.ok) await anotarModelo(env, p.nombre, modelo, false);
        }
      }

      if (incompleta) return json({ success: true, modelo: incompleta.modelo, avisos: errores, ...incompleta.res });

      // 4) Respaldo de Cloudflare (solo si el Worker tiene el binding "AI" de Workers AI)
      if (env.AI) {
        try {
          const out = await env.AI.run("@cf/meta/llama-3.3-70b-instruct-fp8-fast", {
            messages: [{ role: "system", content: sistema(60000) }].concat(turnos.map(t => ({ role: t.user ? "user" : "assistant", content: t.texto }))),
            response_format: { type: "json_schema", json_schema: esquemaJson(ESQUEMA_ASISTENTE) },
            max_tokens: 4000, temperature: 0,
          });
          const res = leerRespuestaIA(typeof out.response === "string" ? out.response : JSON.stringify(out.response || {}));
          if (res) return json({ success: true, modelo: "llama-3.3-70b (Cloudflare)", avisos: errores, ...res });
        } catch (e) { errores.push("Cloudflare AI: " + e.message); }
      }
      if (!errores.length) errores.push("no hay ninguna clave de IA (GEMINI_API_KEY, NVIDIA_API_KEY o GROQ_API_KEY) en el Worker");
      return json({ success: false, error: "La IA no respondió (" + errores.join(" · ") + "). Intenta de nuevo en un momento." }, 503);
    }

    function leerRespuestaIA(texto) {
      let o;
      try {
        const c = String(texto || "").replace(/<think>[\s\S]*?<\/think>/gi, "").trim().replace(/^```(json)?\s*/i, "").replace(/\s*```$/, "").trim();
        try { o = JSON.parse(c); } catch (_) { o = JSON.parse(c.match(/\{[\s\S]*\}/)[0]); }
      } catch (_) { return null; }
      if (!o || typeof o !== "object") return null;
      const acciones = (Array.isArray(o.acciones) ? o.acciones.slice(0, 200) : []).map(ordenarAccion).filter(Boolean);
      return { respuesta: str(o.respuesta), acciones };
    }

    // Algunas IA ponen los datos fuera de "campos" (o con otro nombre, o como texto JSON): se acomodan.
    const CAMPOS_IA = ["origen", "fecha", "cliente", "detalle", "operador", "estado", "pagado", "costo", "venta", "cantidad", "proveedor", "metodo",
      "acreedor", "concepto", "moneda", "valor", "abonos", "notas", "tipo_mov", "cat", "monto"];
    function ordenarAccion(a) {
      if (!a || typeof a !== "object" || !a.tipo) return null;
      let c = a.campos;
      if (typeof c === "string") { try { c = JSON.parse(c); } catch (_) { c = {}; } }
      c = Object.assign({}, a.datos, a.fields, a.data, c && typeof c === "object" ? c : {});
      for (const k of CAMPOS_IA) if (k in a && k !== "monto" && (c[k] === undefined || c[k] === null || c[k] === "")) c[k] = a[k];
      if (a.tipo === "crear_gasto" && a.monto != null && c.monto == null) c.monto = a.monto;
      for (const k of Object.keys(c)) if (c[k] === null || c[k] === "") delete c[k];
      const out = { tipo: str(a.tipo), campos: c };
      if (a.id != null && a.id !== "") out.id = str(a.id);
      if (a.monto != null) out.monto = a.monto;
      return out;
    }
    // Si una acción de crear llega sin lo indispensable, dice qué falta (para pedírsela a otro modelo)
    function accionesIncompletas(acciones) {
      for (const a of acciones) {
        const c = a.campos || {};
        if (a.tipo === "crear_servicio" && (!str(c.cliente) || !(str(c.detalle) || str(c.operador)))) return "mandó el servicio sin cliente o sin qué servicio es";
        if (a.tipo === "crear_deuda" && (!str(c.acreedor) || !(Number(c.valor) > 0))) return "mandó la deuda sin acreedor o sin valor";
        if (a.tipo === "crear_gasto" && !(Number(c.monto) > 0)) return "mandó el gasto sin monto";
        if (/^(editar|eliminar|abonar)_/.test(a.tipo) && !a.id) return "mandó una edición sin id";
        if (/^editar_/.test(a.tipo) && !Object.keys(c).length) return "mandó una edición sin cambios";
      }
      return "";
    }

    // =====================================================================
    try {
      // ------------------------ Finanzas del dueño (/fin/...) y su bot de Telegram ------------------------
      if (!interno && url.pathname.startsWith("/fin/")) {
        const dueno = await esAdmin(null), fr = await rutaFinanzas(request, env, url, { json, esAdmin: () => dueno, socio: socioActual, ip, limitado, tasa: tasaUsdCop, base: url.origin });
        if (fr) return fr;
      }
      // ------------------------ Webhook de Bold ------------------------
      if (url.pathname.replace(/\/+$/, "") === "/bold/webhook") {
        if (request.method !== "POST") return new Response("ok");
        const raw = new Uint8Array(await request.arrayBuffer());
        // Firma: HMAC-SHA256 (hex) del cuerpo en base64, con la llave secreta (en pruebas Bold firma con llave vacía).
        let b = "";
        for (let i = 0; i < raw.length; i += 8192) b += String.fromCharCode.apply(null, raw.subarray(i, i + 8192));
        const cuerpo64 = btoa(b);
        const firma = str(request.headers.get("x-bold-signature")).toLowerCase();
        const hmac = async (llave) => {
          const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(llave), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
          const s = new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(cuerpo64)));
          return Array.from(s, x => x.toString(16).padStart(2, "0")).join("");
        };
        const iguales = (a, c) => { if (a.length !== c.length) return false; let x = 0; for (let i = 0; i < a.length; i++) x |= a.charCodeAt(i) ^ c.charCodeAt(i); return x === 0; };
        const secreta = str(env.BOLD_LLAVE_SECRETA);
        const conSecreta = !!secreta && !!firma && iguales(firma, await hmac(secreta));
        const deprueba = modo === "pruebas" && !!firma && iguales(firma, await hmac(""));
        if (!conSecreta && !deprueba) return new Response("Invalid signature", { status: 400 });
        let ev = null;
        try { ev = JSON.parse(new TextDecoder().decode(raw)); } catch (_) { return new Response("JSON inválido", { status: 400 }); }
        enSegundoPlano(procesarEventoBold(ev, conSecreta));
        return new Response("ok");
      }

      // ---------------------------- GET ----------------------------
      if (request.method === "GET") {
        const action = url.searchParams.get("action") || "get_orders";
        const pin = str(url.searchParams.get("pin"));
        const celular = str(url.searchParams.get("celular"));

        if (action === "visita") { if (canal === "W" && !limitado("vis:" + ip, 300, 600000)) visita(""); return json({ success: true }); }
        if (canal === "A" && (action === "get_precios" || action === "get_rate")) visita("");

        if (action === "get_precios") {
          const a = await alzas(env), mas = (l, s) => Object.fromEntries(Object.entries(l).filter(([, v]) => v).map(([n, v]) => [n, v + (s[n] || 0)]));
          return json({ success: true, ORD: mas(PRECIOS_REGISTRO, a.ORD), ESIM: mas(PRECIOS_ESIM, a.ESIM), RENT: a.RENT, off: (({ rentas, ...off }) => off)(await apagados(env)), promo: await rebajas(env), aviso: await avisoActivo(env) });
        }
        if (action === "get_aviso") return json({ success: true, aviso: await avisoActivo(env) });
        if (action === "aviso_img") {
          await prepararAviso(env);
          const a = await env.DB.prepare("SELECT img FROM aviso_web WHERE id = ?").bind(Number(url.searchParams.get("id")) || 0).first();
          if (!a) return new Response("No encontrada", { status: 404, headers: cors });
          return new Response(Uint8Array.from(atob(a.img), c => c.charCodeAt(0)), { headers: { ...cors, "Content-Type": "image/jpeg", "X-Content-Type-Options": "nosniff", "Cache-Control": "public, max-age=31536000, immutable" } });
        }
        if (action === "get_rate") return json({ success: true, rate: await tasaUsdCop(), margen_usd: RENTA_MARGEN_USD });

        // ¿Se puede pagar con Bold? (en modo pruebas solo los celulares de prueba)
        // Con pin + celular también dice los descuentos de este cliente y su progreso al VIP.
        // Formas de pago activas (sin datos privados): PAGOS, las páginas de pedido y la app.
        if (action === "get_metodos") {
          await prepararMetodos(env);
          const base = url.origin + url.pathname;
          return json({ success: true, llave: await llaveOn(), metodos: (await filas("SELECT id, nombre, dato, titular, nota, color, logo, qr, activo, orden, actualizado FROM metodos_pago WHERE activo = 1 ORDER BY orden, id")).map(m => metodoPublico(base, m)) });
        }
        if (action === "foto") {
          await prepararFotos(env);
          const f = await env.DB.prepare("SELECT img FROM fotos_cliente WHERE k = ?").bind(str(url.searchParams.get("k")).slice(0, 40)).first();
          const x = f && /^data:(image\/(?:png|jpeg|webp));base64,(.+)$/.exec(f.img || "");
          if (!x) return new Response("No encontrada", { status: 404, headers: cors });
          return new Response(Uint8Array.from(atob(x[2]), c => c.charCodeAt(0)), { headers: { ...cors, "Content-Type": x[1], "Cache-Control": "public, max-age=31536000, immutable" } });
        }
        if (action === "metodo_img") {
          await prepararMetodos(env);
          const k = url.searchParams.get("k") === "logo" ? "logo" : "qr", m = await env.DB.prepare("SELECT " + k + " AS v FROM metodos_pago WHERE id = ?").bind(Number(url.searchParams.get("id")) || 0).first();
          const x = m && /^data:(image\/(?:png|jpeg|webp));base64,(.+)$/.exec(m.v || "");
          if (!x) return new Response("No encontrada", { status: 404, headers: cors });
          return new Response(Uint8Array.from(atob(x[2]), c => c.charCodeAt(0)), { headers: { ...cors, "Content-Type": x[1], "Cache-Control": "public, max-age=31536000, immutable" } });
        }
        if (action === "get_pagos_config") {
          const cel = celular.replace(/\D/g, "");
          if (pin) {
            if (limitado("get:" + ip, 120, 600000)) return json({ success: false, error: "Demasiados intentos." }, 429);
            const cli = await clienteValido(pin, celular);
            if (!cli) return json({ success: false, error: "PIN o celular incorrectos." }, 401);
            const cuenta = await cuentaCliente(cli);
            return json({ success: true, modo: modo || "apagado", ...opcionesPago(cli), llave: await llaveOn(), bold_recargo: recargoDe(cli), cliente: cuenta, saldo: await saldoDe(cli.celular),
              ...(esCeoCli(cli) ? { ceo: await preciosCeo(env) } : {}) });
          }
          return json({ success: true, bold: boldPermitido(cel ? { celular: cel } : null), llave: await llaveOn(), bold_recargo: boldRecargo, modo: modo || "apagado" });
        }

        // Saldo a favor del cliente, sus movimientos y sus devoluciones
        if (action === "get_saldo") {
          if (limitado("get:" + ip, 120, 600000)) return json({ success: false, error: "Demasiados intentos." }, 429);
          const cli = await clienteValido(pin, celular);
          if (!cli) return json({ success: false, error: "PIN o celular incorrectos." }, 401);
          return json({ success: true, ...await verSaldo(cli.celular) });
        }

        // La página/app pregunta cómo va el pago de su pedido (y si ya llegó la eSIM)
        if (action === "bold_estado") {
          if (limitado("bold:" + ip, 120, 600000)) return json({ success: false, error: "Demasiados intentos." }, 429);
          const cli = await clienteValido(pin, celular);
          if (!cli) return json({ success: false, error: "PIN o celular incorrectos." }, 401);
          await prepararBold(env);
          const nro = str(url.searchParams.get("numero_orden"));
          const pref = nro.split("-")[0];
          if (!SERVICES[pref]) return json({ success: false, error: "Pedido no encontrado." }, 404);
          let o = await env.DB.prepare("SELECT * FROM " + SERVICES[pref].table + " WHERE numero_orden = ? AND celular = ?").bind(nro, cli.celular).first();
          if (!o) return json({ success: false, error: "Pedido no encontrado." }, 404);
          try { o = await revisarPagoOrden(pref, o, str(url.searchParams.get("id")).slice(0, 80)); } catch (e) { console.error("bold_estado:", e && e.message); }
          return json({ success: true, orden: {
            numero_orden: o.numero_orden, precio: o.precio, pago: o.pago, estado: o.estado,
            bold_estado: o.bold_estado || "", bold_url: o.bold_estado === "PENDIENTE" ? o.bold_url || "" : "",
            saldo_usado: await usoDe(nro), saldo_abonado: await netoDe(nro, "ABONO"), motivo_rechazo: ((await conSaldo(cli.celular, [o]))[0] || {}).motivo_rechazo || "",
            bold_metodo: o.bold_metodo || "", operador: o.operador || "", cantidad: o.cantidad || 1, tool: o.tool || "", tiempo: o.tiempo || "",
            qr_url: o.qr_url || "", numero_esim: o.numero_esim || "", credenciales: o.credenciales || "",
          } });
        }

        const porCliente = { get_client_orders: "ordenes", get_client_esim_orders: "ordenes_esim", get_client_rental_orders: "ordenes_rentas" };
        if (porCliente[action]) {
          if (limitado("get:" + ip, 120, 600000)) return json({ success: false, error: "Demasiados intentos." }, 429);
          const cli = await clienteValido(pin, celular);
          if (!cli) return json({ success: false, error: "PIN o celular incorrectos." }, 401);
          const { results } = await env.DB.prepare("SELECT * FROM " + porCliente[action] + " WHERE celular = ? ORDER BY id DESC").bind(cli.celular).all();
          return json({ success: true, ordenes: await conSaldo(cli.celular, results || []), cliente: await cuentaCliente(cli) });
        }

        const dueno = await esAdmin(null);
        if (!dueno) socio = await socioActual();
        if (socio && !SOCIO_VE.includes(action)) return soloDueno();
        if (!socio && !dueno) { if (limitado("adm:" + ip, 20, 600000)) return json({ success: false, error: "Demasiados intentos." }, 429); return noAuth(); }

        if (action === "admin_check") return json(socio ? { success: true, rol: "SOCIO", nombre: socio.usuario, tope_cop: socio.tope_cop } : { success: true, rol: "DUENO" });
        // Pedidos que aún esperan el pago de Bold (o lo abandonaron) no se muestran al admin.
        const SIN_BOLD_PENDIENTE = " WHERE COALESCE(bold_estado, '') NOT IN ('PENDIENTE', 'RECHAZADO') ORDER BY id DESC";
        if (["get_orders", "get_esim_orders", "get_rental_orders"].includes(action)) { await prepararBold(env); enSegundoPlano(conciliarPendientes()); }
        if (action === "get_bold") return json({ success: true, encendido: !!modoBC, disponible: !!modoB, modo: modoB || "apagado", recargo: boldRecargo, recargo_ceo: boldRecargoCeo, llave: await llaveOn() });
        // Pedidos que el cliente empezó y no terminó de pagar en línea: no salen en las listas. Solo el dueño (no está en SOCIO_VE).
        if (action === "get_sin_pagar") {
          await prepararBold(env); await prepararSaldo(env);
          const l = [];
          for (const [pref, sv] of Object.entries(SERVICES)) for (const o of await filas("SELECT *, " + SQL_USO + " FROM " + sv.table + " WHERE bold_estado = 'PENDIENTE' ORDER BY id DESC LIMIT 100"))
            l.push({ numero_orden: o.numero_orden, nombre: o.nombre || "", celular: o.celular || "", servicio: textoServicio(pref, o), precio: num(o.precio), saldo: Math.max(0, -o.uso), fecha: o.fecha || "" });
          return json({ success: true, pedidos: l.sort((a, b) => (a.fecha < b.fecha ? 1 : -1)) });
        }
        if (action === "get_auto") {
          await prepararAuto(env);
          const cfg = Object.fromEntries(((await env.DB.prepare("SELECT k, v FROM auto_config").all()).results || []).map(x => [x.k, x.v]));
          return json({ success: true, servicios: { ORD: conPrecio(PRECIOS_REGISTRO), ESIM: conPrecio(PRECIOS_ESIM) }, off: await apagados(env), cupo: CUPO_FIADO, activo: Object.fromEntries(Object.keys(SERVICES).map(p => [p, cfg["activo_" + p] === "1"])),
            saldos: Object.keys(cfg).filter(k => k.startsWith("saldo_")).map(k => JSON.parse(cfg[k])),
            pedidos: (await env.DB.prepare("SELECT numero_orden, seccion, estado, motivo, proveedor, prov_ref, respuesta, costo_usd, costo_cop FROM auto_pedidos ORDER BY creado DESC LIMIT 500").all()).results || [] });
        }
        // Gestor de APIs: solo el dueño (no está en SOCIO_VE). zona-gsm-server deja en "apis" los proveedores, sus servicios y costos.
        if (action === "get_apis") {
          const { apis, cfg, rentas } = await mapaApis(env), rate = await tasaUsdCop(), off = await apagados(env);
          if (!apis) return json({ success: false, error: "Todavía no llegan los datos del proveedor. Intenta en 5 minutos." }, 503);
          const listas = { ORD: PRECIOS_REGISTRO, ESIM: PRECIOS_ESIM }, sube = await alzas(env), fijos = await ventasDueno(env);
          return json({ success: true, t: apis.t, rate, provs: apis.provs, servicios: apis.servicios, activo: Object.fromEntries(Object.keys(SERVICES).map(p => [p, cfg["activo_" + p] === "1"])),
            rentas: off.rentas.tools.map(n => ({ n, dura: TOOLS_RENTA[n][1], venta: calcularRenta(n, sube.RENT, rate), fijo: !!fijos["RENT:" + n], sid: rentas[n] || "", base: apis.base[n] || "", pide: apis.pide[n] || [], off: off.RENT.includes(n) })),
            otros: ["ORD", "ESIM"].flatMap(s => apis[s].filter(x => listas[s][x.n]).map(x => ({ s, ...x, venta: listas[s][x.n] + (sube[s][x.n] || 0), fijo: !!fijos[s + ":" + x.n], off: off[s].includes(x.n) }))) });
        }
        // Resumen del admin: qué se pidió y quién, lo que hay que devolver a cada proveedor y la ganancia. Solo el dueño (no está en SOCIO_VE).
        // El costo es el real cuando el pedido pasó por la API (o está en Cuentas); si no, el del proveedor de hoy («aprox.»).
        // Descuento sobre la ganancia y aviso al entrar (solo el dueño: no están en las listas de los socios)
        if (action === "get_promo") {
          const a = await avisoDe(env), l = Object.entries(await normalYCosto(env)).flatMap(([s, m]) => Object.entries(m).map(([n, x]) => ({ s, n, normal: x.normal, costo: Math.ceil(x.costo) }))).filter(x => x.costo > 0 && x.normal > x.costo);
          const uno = (s) => l.filter(x => x.s === s).sort((x, y) => y.normal - x.normal)[0];
          return json({ success: true, pct: await promoPct(env), aviso: a.id, aviso_on: !!a.activo, ejemplos: ["ORD", "ESIM", "RENT"].map(uno).filter(Boolean) });
        }
        if (action === "get_metodos_admin") {
          await prepararMetodos(env);
          const base = url.origin + url.pathname;
          return json({ success: true, metodos: (await filas("SELECT id, nombre, dato, titular, nota, color, logo, qr, activo, orden, actualizado FROM metodos_pago ORDER BY orden, id")).map(m => metodoPublico(base, m)) });
        }
        if (action === "get_resumen") {
          const hoyB = new Date(Date.now() - 5 * 3600000).toISOString().slice(0, 10), dias = url.searchParams.get("mes") === "1" ? Number(hoyB.slice(8, 10)) : Math.min(31, Math.max(1, Math.round(num(url.searchParams.get("dias"))) || 1));
          const desde = new Date(Date.parse(hoyB + "T05:00:00Z") - (dias - 1) * 86400000).toISOString().slice(0, 19).replace("T", " ");
          const [{ apis }, rate] = await Promise.all([mapaApis(env), tasaUsdCop()]), provs = (apis && apis.provs) || [];
          const provDe = (pref) => (provs.find(p => pref === "RENT" ? p.id === apis.rentas_de : /registro|esim/i.test(p.usa || "")) || {}).nombre || (pref === "RENT" ? "Rentas" : "No Registro y eSIM");
          const costoApi = (pref, o) => {
            if (!apis) return 0;
            const cant = Math.max(1, Math.round(num(o.cantidad)) || 1);
            if (pref === "RENT") { const sid = (apis.base || {})[sinTildes(o.tool)], x = (apis.servicios || []).find(v => String(v.sid) === String(sid)); return x ? x.costo * cant : 0; }
            let op = sinTildes(o.operador).replace(/^(NO REGISTRO|E-?SIM)\s+/, ""); if (op === "EXITO") op = "MOVIL EXITO"; if (op === "CLARO_LINEA") op = "CLARO";
            const x = (apis[pref] || []).find(v => v.n === op); return x ? x.costo * cant : 0;
          };
          const NOM = { ORD: "No Registro", ESIM: "eSIM", RENT: "" }, lista = [];
          for (const [pref, sv] of Object.entries(SERVICES)) {
            let rows = [];
            try {
              rows = await filas(`SELECT o.*, a.estado auto, a.costo_cop, m.costo m_costo, (SELECT nombre FROM clientes c WHERE c.celular = o.celular) cli FROM ${sv.table} o
                LEFT JOIN auto_pedidos a ON a.numero_orden = o.numero_orden LEFT JOIN cuentas_movimientos m ON m.external_key = ? || o.numero_orden
                WHERE o.fecha >= ? AND COALESCE(o.bold_estado, '') NOT IN ('PENDIENTE', 'RECHAZADO') AND LOWER(COALESCE(o.estado, '')) NOT LIKE 'rechaz%'`, pref + ":", desde);
            } catch (_) { continue; }
            for (const o of rows) {
              const real = (o.auto === "LISTO" && num(o.costo_cop)) || num(o.m_costo), costo = Math.round(real || costoApi(pref, o) * rate);
              lista.push({ nro: o.numero_orden, fecha: o.fecha, cliente: o.cli || o.nombre || o.celular || "", servicio: (NOM[pref] ? NOM[pref] + " " : "") + String(sv.op(o)).replace(/^(no registro|e-?sim)\s+/i, "") + (pref === "RENT" && o.duracion ? " " + o.duracion : ""),
                venta: Math.round(num(o.precio)), costo, aprox: !real, proveedor: provDe(pref), pagado: /^pagado$/i.test(o.pago || ""), estado: o.estado || "" });
            }
          }
          lista.sort((a, b) => (a.fecha < b.fecha ? 1 : -1));
          const suma = (l, k) => l.reduce((n, x) => n + x[k], 0), por = {};
          for (const x of lista) por[x.proveedor] = (por[x.proveedor] || 0) + x.costo;
          return json({ success: true, dias, desde, rate: Math.round(rate), pedidos: lista, venta: suma(lista, "venta"), costo: suma(lista, "costo"), ganancia: suma(lista, "venta") - suma(lista, "costo"),
            por_proveedor: Object.entries(por).map(([nombre, costo]) => ({ nombre, costo })).sort((a, b) => b.costo - a.costo) });
        }
        // Cuentas: solo el dueño (no está en SOCIO_VE). La Caja la deja zona-gsm-server en "caja_server" cada 15 minutos.
        // Con el código de Google Authenticator activo, las cuentas piden también la sesión de /fin/.
        // También la hoja vieja (cuentas-excel): con el código activo, todo pide la sesión de Authenticator.
        const CUENTAS_FIN = ["get_cuentas2", "set_cuadre", "create_cuenta_gasto", "delete_cuenta_gasto", "get_cuentas_data"];
        if (CUENTAS_FIN.includes(action) && !socio && !(await finPermitido(env, request))) return json({ success: false, error: "Escribe el código de Google Authenticator.", fin: "codigo" }, 423);
        if (action === "get_cuentas2") {
          await prepararSaldo(env); await prepararCuadre(env);
          const caja = await env.DB.prepare("SELECT v FROM auto_config WHERE k = 'caja_server'").first();
          const favor = await env.DB.prepare("SELECT COALESCE(SUM(n), 0) AS n FROM (SELECT SUM(monto) AS n FROM saldo_movs GROUP BY celular HAVING n > 0)").first();
          return json({ success: true, caja: caja ? JSON.parse(caja.v) : null, favor: favor ? favor.n : 0,
            saldos: await filas("SELECT cuenta, monto, t FROM cuentas_saldos"),
            gastos: await filas("SELECT id, fecha, descripcion, monto FROM cuentas_gastos WHERE fecha >= ? ORDER BY fecha DESC, creado_en DESC", new Date(Date.now() - 100 * 86400000).toISOString().slice(0, 10)) });
        }
        // Visitas: solo el dueño (no está en SOCIO_VE).
        if (action === "get_saldos") {
          await prepararSaldo(env);
          const nom = "(SELECT nombre FROM clientes c WHERE c.celular = x.celular) AS nombre", ordenes = {};
          for (const o of await filas("SELECT ref, tipo, SUM(monto) AS n FROM saldo_movs WHERE tipo IN ('USO', 'ABONO') GROUP BY ref, tipo HAVING n <> 0")) (ordenes[o.ref] = ordenes[o.ref] || {})[o.tipo === "USO" ? "usado" : "abonado"] = Math.abs(o.n);
          return json({ success: true, ordenes,
            clientes: await filas("SELECT x.celular, SUM(x.monto) AS saldo, " + nom + " FROM saldo_movs x GROUP BY x.celular HAVING saldo > 0 ORDER BY saldo DESC"),
            pendientes: await filas("SELECT x.*, " + nom + " FROM saldo_devoluciones x WHERE estado = 'PENDIENTE' ORDER BY creado"),
            resueltas: await filas("SELECT x.*, " + nom + " FROM saldo_devoluciones x WHERE estado <> 'PENDIENTE' ORDER BY resuelto DESC LIMIT 30"),
            movimientos: await filas("SELECT x.*, " + nom + " FROM saldo_movs x ORDER BY id DESC LIMIT 100"),
          });
        }
        if (action === "get_visitas") return json({ success: true, ...await verVisitas(env) });
        if (action === "get_orders") return json({ success: true, ordenes: sinPin((await env.DB.prepare("SELECT * FROM ordenes" + SIN_BOLD_PENDIENTE).all()).results) });
        if (action === "get_clients") {
          const clientes = (await env.DB.prepare("SELECT * FROM clientes ORDER BY id DESC").all()).results || [];
          // Servicios completados y pagados de cada cliente (para el VIP automático)
          const cuenta = {};
          for (const sv of Object.values(SERVICES)) {
            const { results } = await env.DB.prepare("SELECT celular, COUNT(*) AS n FROM " + sv.table +
              " WHERE LOWER(COALESCE(pago, '')) = 'pagado' AND UPPER(COALESCE(estado, '')) IN ('EXITOSO', 'COMPLETADO', 'ENTREGADO') GROUP BY celular").all();
            for (const r of results || []) cuenta[r.celular] = (cuenta[r.celular] || 0) + r.n;
          }
          await prepararFotos(env);
          const fotos = {}, base = url.origin + url.pathname;
          for (const f of await filas("SELECT celular, k FROM fotos_cliente")) fotos[f.celular] = urlFoto(base, f.k);
          // Clientes frenados por fallar el PIN (solo lo ve el dueño): "c:celular" o "e:conexión|celular"
          const frenados = new Set();
          if (!socio) {
            await prepararPin(env);
            for (const b of await filas("SELECT k FROM pin_intentos WHERE vence > ? AND ((k LIKE 'c:%' AND n >= ?) OR (k LIKE 'e:%' AND n >= ?))", Date.now(), TOPE_PIN.celular[0], TOPE_PIN.equipo[0]))
              frenados.add(b.k.startsWith("c:") ? b.k.slice(2) : b.k.split("|")[1]);
          }
          for (const c of clientes) {
            c.pin_bloqueado = frenados.has(str(c.celular)) ? 1 : 0;
            c.foto = fotos[c.celular] || "";
            c.servicios = cuenta[c.celular] || 0;
            c.pago_despues = Number(c.pago_despues) === 1 ? 1 : 0;
            c.vip_bloqueado = Number(c.vip_bloqueado) === 1 ? 1 : 0;
          }
          return json({ success: true, clientes: sinPin(clientes), vip_meta: VIP_META });
        }
        if (action === "get_fuentes") {
          // Publicidad: por cada fuente, clientes nuevos, pedidos, pedidos pagados y ventas pagadas
          const res = {};
          const fila = (f) => res[f] || (res[f] = { fuente: f, clientes: 0, pedidos: 0, pagados: 0, ventas: 0 });
          const { results: cs } = await env.DB.prepare("SELECT fuente, COUNT(*) AS n FROM clientes WHERE COALESCE(fuente, '') <> '' GROUP BY fuente").all();
          for (const r of cs || []) fila(r.fuente).clientes += r.n;
          await prepararBold(env);
          for (const sv of Object.values(SERVICES)) {
            const { results } = await env.DB.prepare("SELECT fuente, pago, bold_estado, precio FROM " + sv.table + " WHERE COALESCE(fuente, '') <> ''").all();
            for (const o of results || []) {
              if (o.bold_estado === "PENDIENTE" || o.bold_estado === "RECHAZADO") continue;
              const x = fila(o.fuente);
              x.pedidos++;
              if (str(o.pago).toLowerCase() === "pagado") { x.pagados++; x.ventas += num(o.precio); }
            }
          }
          return json({ success: true, fuentes: Object.values(res).sort((a, b) => b.ventas - a.ventas || b.clientes - a.clientes) });
        }
        if (action === "get_esim_orders") return json({ success: true, ordenes: sinPin((await env.DB.prepare("SELECT * FROM ordenes_esim" + SIN_BOLD_PENDIENTE).all()).results) });
        if (action === "get_rental_orders") return json({ success: true, ordenes: sinPin((await env.DB.prepare("SELECT * FROM ordenes_rentas" + SIN_BOLD_PENDIENTE).all()).results || []) });
        if (action === "get_esim_inventario") {
          await prepararBold(env);
          const { results: disp } = await env.DB.prepare("SELECT id, operador, numero, qr_url, creado FROM esim_inventario WHERE estado = 'DISPONIBLE' ORDER BY id").all();
          const { results: ent } = await env.DB.prepare("SELECT id, operador, numero, numero_orden, entregado FROM esim_inventario WHERE estado = 'ENTREGADA' ORDER BY entregado DESC LIMIT 30").all();
          const conteo = {};
          for (const op of Object.keys(PRECIOS_ESIM)) conteo[op] = 0;
          for (const x of disp || []) conteo[x.operador] = (conteo[x.operador] || 0) + 1;
          const { results: espera } = await env.DB.prepare("SELECT numero_orden, operador, cantidad, nombre FROM ordenes_esim WHERE bold_estado = 'APROBADO' AND (qr_url IS NULL OR qr_url = '') AND UPPER(COALESCE(estado, '')) NOT IN ('RECHAZADO', 'CANCELADO', 'EXITOSO', 'COMPLETADO', 'ENTREGADO') ORDER BY id").all();
          return json({ success: true, conteo, disponibles: disp || [], entregadas: ent || [], esperando: espera || [], modo: modo || "apagado", bold: modoBC || "apagado" });
        }
        if (action === "get_cuentas_data") {
          await prepararCuentas(env);
          await sincronizarCuentas();
          const { results: movimientos } = await env.DB.prepare("SELECT * FROM cuentas_movimientos ORDER BY fecha ASC, creado_en ASC, rowid ASC").all();
          const { results: gastos } = await env.DB.prepare("SELECT * FROM cuentas_gastos ORDER BY fecha DESC, creado_en DESC").all();
          const { results: registros } = await env.DB.prepare("SELECT id, hoja, fecha, datos, lote FROM cuentas_registros ORDER BY fecha ASC, creado_en ASC, rowid ASC").all();
          // Para que el Excel muestre lo anotado en Cuentas (página o Telegram) y la hoja «Panel Server».
          let fin = [], server = null;
          try { fin = (await env.DB.prepare("SELECT id, fecha, tipo, ambito, categoria, cuenta, destino, monto, nota, origen, creado FROM fin_movs WHERE anulado = 0 AND persona = 'dueno' ORDER BY fecha ASC, creado ASC").all()).results || []; } catch (_) { /* aún sin finanzas */ }
          try { const x = await env.DB.prepare("SELECT v FROM auto_config WHERE k = 'server_pedidos'").first(); server = x ? JSON.parse(x.v) : null; } catch (_) { /* aún no llega */ }
          return json({ success: true, movimientos: movimientos || [], gastos: gastos || [], registros: registros || [], fin, server });
        }
        return json({ success: false, error: "Acción no válida" }, 400);
      }

      // ---------------------------- POST ----------------------------
      if (request.method === "POST") {
        const data = await request.json();
        const action = str(data.action) || "create_order";

        // zona-gsm-server avisa: pedido entregado, o algo que debe ver el admin
        if (interno) {
          if (action === "push_server") return json({ success: true, estados: await pushServer(env, (Array.isArray(data.envios) ? data.envios : []).slice(0, 20)) });
          if (action === "admin_clave") {
            const error = await ponerClaveAdmin(env, String(data.clave || ""));
            if (error) return json({ success: false, error }, 400);
            enSegundoPlano(avisoTelegram("🔐 *Se cambió la clave del administrador de zonagsm.site*\nSe cerraron todas las sesiones. Si no fuiste tú, cambia ya tu contraseña de zonagsmserver.com."));
            return json({ success: true });
          }
          if (action === "auto_rechazo") return rechazarSolo(str(data.numero_orden), str(data.texto));
          if (action !== "auto_aviso") return json({ success: false, error: "Acción no válida" }, 400);
          const nro = str(data.numero_orden), pref = nro.split("-")[0], sv = SERVICES[pref];
          if (!sv) return json({ success: false, error: "Pedido no válido" }, 400);
          if (data.listo) { avisarCambio(sv, nro); revisarVipDeOrden(sv, nro); }
          // Sin signos de Markdown: el texto del proveedor podría romper el mensaje.
          enSegundoPlano(avisoTelegram(data.listo ? "✅ *Pedido entregado solo*\n*Orden N°:* " + nro : str(data.texto).replace(/[*_`\[\]]/g, " ") + "\n*Orden N°:* " + nro + "\nEl cliente lo ve En Proceso."));
          return json({ success: true });
        }

        // públicas
        if (action === "register_client") {
          if (limitado("reg:" + ip, 5, 3600000)) return json({ success: false, error: "Demasiados intentos." }, 429);
          const pin = str(data.pin), cel = str(data.celular).replace(/\D/g, ""), nombre = limpio(data.nombre);
          if (!/^\d{4}$/.test(pin) || cel.length < 7 || !nombre) return json({ success: false, error: "Datos inválidos." }, 400);
          const existe = await env.DB.prepare("SELECT id FROM clientes WHERE pin = ? OR celular = ?").bind(pin, cel).first();
          if (existe) return json({ success: false, error: "El PIN o el celular ya están registrados." }, 400);
          await env.DB.prepare("INSERT INTO clientes (pin, celular, nombre) VALUES (?, ?, ?)").bind(pin, cel, nombre).run();
          const fuente = fuenteDe(data.fuente);
          if (fuente) await env.DB.prepare("UPDATE clientes SET fuente = ? WHERE celular = ?").bind(fuente, cel).run();
          return json({ success: true });
        }
        if (action === "pin_exists") {
          if (limitado("pin:" + ip, 30, 600000)) return json({ success: false, error: "Demasiados intentos." }, 429);
          await prepararPin(env);
          const ya = Date.now();
          const van = await env.DB.prepare(`INSERT INTO pin_intentos (k, n, vence) VALUES (?1, 1, ?2)
            ON CONFLICT(k) DO UPDATE SET n = CASE WHEN vence <= ?3 THEN 1 ELSE n + 1 END, vence = CASE WHEN vence <= ?3 THEN excluded.vence ELSE vence END RETURNING n`)
            .bind("x:" + redDe(ip), ya + TOPE_PIN.existe[1], ya).first();
          if (van.n > TOPE_PIN.existe[0]) throw new PinBloqueado();
          const r = await env.DB.prepare("SELECT id FROM clientes WHERE pin = ?").bind(str(data.pin)).first();
          return json({ success: true, exists: !!r });
        }
        if (action === "login_client") {
          if (limitado("login:" + ip, 30, 600000)) return json({ success: false, error: "Demasiados intentos. Espera unos minutos." }, 429);
          const c = await clienteValido(data.pin, data.celular);
          if (!c) return json({ success: false, error: "PIN o celular incorrectos." }, 401);
          const cuenta = await cuentaCliente(c);
          return json({ success: true, cliente: { ...c, ...cuenta } });
        }
        if (CREATE_ACTIONS[action]) return await crearOrden(CREATE_ACTIONS[action], data);

        // Saldo a favor: pedir que se lo devuelvan, cancelar esa solicitud o soltar lo apartado en un pedido sin pagar
        if (action === "pedir_devolucion" || action === "cancelar_devolucion" || action === "liberar_saldo") {
          if (limitado("sal:" + ip, 20, 600000)) return json({ success: false, error: "Demasiados intentos. Espera unos minutos." }, 429);
          const c = await clienteValido(data.pin, data.celular);
          if (!c) return json({ success: false, error: "PIN o celular incorrectos." }, 401);
          if (action === "liberar_saldo") await liberarReservas(c.celular, 0, str(data.numero_orden) || "-");
          else if (action === "cancelar_devolucion") {
            if (!await cancelarDevolucion(str(data.id), str(c.celular), "La cancelaste tú")) return json({ success: false, error: "Esa devolución ya se resolvió." }, 409);
          } else {
            const monto = Number(data.monto), medio = str(data.medio), cuenta = limpio(data.cuenta).slice(0, 60), titular = limpio(data.titular).slice(0, 80);
            if (!Number.isInteger(monto) || monto < 1) return json({ success: false, error: "Escribe cuánto quieres que te devolvamos." }, 400);
            if (!MEDIOS_DEVOLUCION.includes(medio) || cuenta.length < 5 || titular.length < 3) return json({ success: false, error: "Escribe a qué cuenta te lo enviamos y a nombre de quién está." }, 400);
            if (monto > await saldoDe(c.celular)) return json({ success: false, error: "Tu saldo no alcanza para esa devolución." }, 400);
            if (!await crearDevolucion(refDe("DEV-", data.idem), c.celular, monto, { medio, cuenta, titular }, "PENDIENTE")) return json({ success: false, error: "Ya tienes una devolución pendiente." }, 409);
            enSegundoPlano(avisoTelegram("💸 *Piden una devolución*\n*Cliente:* " + str(c.nombre).replace(/[*_`\[\]]/g, " ") + "\n*Cel:* " + c.celular + "\n*Valor:* $" + monto.toLocaleString("es-CO") + "\nLa cuenta está en el Admin, pestaña Saldos."));
          }
          return json({ success: true, ...await verSaldo(c.celular) });
        }

        // El cliente cancela un pedido suyo que no terminó de pagar
        if (action === "cancelar_pedido") {
          if (limitado("can:" + ip, 20, 600000)) return json({ success: false, error: "Demasiados intentos. Espera unos minutos." }, 429);
          const c = await clienteValido(data.pin, data.celular);
          if (!c) return json({ success: false, error: "PIN o celular incorrectos." }, 401);
          const nro = str(data.numero_orden), pref = nro.split("-")[0], sv = SERVICES[pref];
          const o = sv && await env.DB.prepare("SELECT * FROM " + sv.table + " WHERE numero_orden = ? AND celular = ?").bind(nro, c.celular).first();
          if (!o) return json({ success: false, error: "Pedido no encontrado." }, 404);
          return await cancelarSinPago(pref, o) || json({ success: true });
        }

        // Foto de perfil del cliente (la sube él mismo con su PIN). quitar = la borra.
        if (action === "foto_guardar") {
          if (limitado("foto:" + ip, 20, 600000)) return json({ success: false, error: "Demasiados intentos. Espera unos minutos." }, 429);
          const c = await clienteValido(data.pin, data.celular);
          if (!c) return json({ success: false, error: "PIN o celular incorrectos." }, 401);
          await prepararFotos(env);
          if (data.quitar) {
            await env.DB.prepare("DELETE FROM fotos_cliente WHERE celular = ?").bind(c.celular).run();
            return json({ success: true, foto: "" });
          }
          const img = str(data.img);
          if (!IMG_PAGO.test(img)) return json({ success: false, error: "La foto debe ser PNG, JPG o WEBP." }, 400);
          if (img.length > 200000) return json({ success: false, error: "La foto es muy pesada." }, 400);
          const k = crypto.randomUUID().replace(/-/g, "");
          await env.DB.prepare("INSERT INTO fotos_cliente (celular, k, img, actualizado) VALUES (?, ?, ?, ?) ON CONFLICT(celular) DO UPDATE SET k = excluded.k, img = excluded.img, actualizado = excluded.actualizado")
            .bind(c.celular, k, img, new Date().toISOString()).run();
          return json({ success: true, foto: urlFoto(url.origin + url.pathname, k) });
        }

        // La app guarda aquí su "dirección" de notificaciones (token de Firebase)
        if (action === "register_push" || action === "unregister_push") {
          if (limitado("push:" + ip, 30, 600000)) return json({ success: false, error: "Demasiados intentos." }, 429);
          const c = await clienteValido(data.pin, data.celular);
          if (!c) return json({ success: false, error: "PIN o celular incorrectos." }, 401);
          const token = str(data.token);
          if (token.length < 20 || token.length > 4096) return json({ success: false, error: "Token inválido." }, 400);
          await prepararTablaPush(env);
          if (action === "unregister_push") {
            await env.DB.prepare("DELETE FROM push_tokens WHERE token = ?").bind(token).run();
          } else {
            await env.DB.prepare("INSERT INTO push_tokens (token, celular, actualizado) VALUES (?, ?, ?) ON CONFLICT(token) DO UPDATE SET celular = excluded.celular, actualizado = excluded.actualizado")
              .bind(token, str(c.celular), new Date().toISOString()).run();
          }
          return json({ success: true, push: !!env.FCM_SERVICE_ACCOUNT });
        }

        // La página cambia la clave por una sesión: la clave no queda guardada en el navegador.
        if (action === "admin_entrar") {
          if (limitado("adm:" + ip, 20, 600000)) return json({ success: false, error: "Demasiados intentos. Espera 10 minutos." }, 429);
          if (!await claveAdminBuena(env, str(data.clave).slice(0, 300))) return json({ success: false, error: "Clave incorrecta" }, 401);
          return json({ success: true, sesion: await abrirSesionAdmin(env) });
        }

        // a partir de aquí todo es admin
        const dueno = await esAdmin(data);
        if (!dueno) socio = await socioActual();
        if (socio && !SOCIO_HACE.includes(action)) return soloDueno();
        if (!socio && !dueno) { if (limitado("adm:" + ip, 20, 600000)) return json({ success: false, error: "Demasiados intentos." }, 429); return noAuth(); }
        if (["set_cuadre", "create_cuenta_gasto", "delete_cuenta_gasto", "add_cuenta_movimiento", "patch_cuenta_movimiento", "delete_cuenta_movimiento", "save_cuenta_registro", "delete_cuenta_registro", "delete_cuentas_lote", "import_cuentas", "reset_cuentas", "asistente_cuentas"].includes(action) && !(await finPermitido(env, request))) return json({ success: false, error: "Escribe el código de Google Authenticator.", fin: "codigo" }, 423);

        if (socio) {
          const nro = str(data.numero_orden), sv = SERVICES[nro.split("-")[0]];
          if (action === "auto_enviar") {
            // Tope diario: se aparta antes de comprar y en un solo paso, así dos toques a la vez no lo pasan.
            const o = sv && await env.DB.prepare("SELECT precio FROM " + sv.table + " WHERE numero_orden = ?").bind(nro).first(), cop = o ? num(o.precio) : 0;
            const a = await env.DB.prepare("SELECT estado FROM auto_pedidos WHERE numero_orden = ?").bind(nro).first().catch(() => null);
            if (!(cop > 0) || !a) return json({ success: false, error: "Pedido no válido." }, 400);
            // Reenviar algo que quedó por revisar puede comprarlo dos veces: lo decide el dueño.
            if (!["APROBAR", "SIN_SALDO"].includes(a.estado)) return json({ success: false, error: "Este pedido lo debe revisar el dueño." }, 403);
            if (!await env.DB.prepare("SELECT 1 FROM socios_compras WHERE numero_orden = ?").bind(nro).first()) {
              const dia = new Date(Date.now() - 5 * 3600000).toISOString().slice(0, 10), r = await env.DB.prepare("INSERT OR IGNORE INTO socios_compras (numero_orden, socio_id, dia, cop) SELECT ?1, ?2, ?3, ?4 WHERE (SELECT COALESCE(SUM(cop), 0) FROM socios_compras WHERE socio_id = ?2 AND dia = ?3) + ?4 <= ?5").bind(nro, socio.socio_id, dia, cop, socio.tope_cop).run();
              if (!r.meta.changes) return json({ success: false, error: "Con este pedido pasas tu tope diario. Pídele al dueño que lo apruebe." }, 403);
            }
          }
          await anotarSocio(action, [nro, str(data.estado), str(data.seccion), str(data.servicio), str(data.modo), typeof data.online === "boolean" ? (data.online ? "ONLINE" : "OFFLINE") : ""].filter(Boolean).join(" · "));
        }

        if (ADMIN_ACTIONS[action]) return await accionAdmin(action, data);

        if (action === "cancelar_sin_pago") { // solo el dueño: no está en SOCIO_HACE
          const nro = str(data.numero_orden), pref = nro.split("-")[0], sv = SERVICES[pref];
          const o = sv && await env.DB.prepare("SELECT * FROM " + sv.table + " WHERE numero_orden = ?").bind(nro).first();
          if (!o) return json({ success: false, error: "Pedido no encontrado." }, 404);
          const no = await cancelarSinPago(pref, o);
          if (no) return no;
          avisarCambio(sv, nro);
          return json({ success: true });
        }

        // ---------- Saldos y devoluciones (solo el dueño: no están en SOCIO_HACE) ----------
        if (action === "saldo_devolucion") {
          await prepararSaldo(env);
          const id = str(data.id);
          if (data.accion === "cancelar") return await cancelarDevolucion(id, "", limpio(data.nota) || "Vuelve a tu saldo") ? json({ success: true }) : json({ success: false, error: "Esa devolución ya se resolvió." }, 409);
          let foto = null;
          if (data.comprobanteBase64) { const s = await subirImagen(data.comprobanteBase64); if (!s.url) return json({ success: false, error: s.error }, 502); foto = s.url; }
          const r = await env.DB.prepare("UPDATE saldo_devoluciones SET estado = 'PAGADA', nota = ?, comprobante_url = ?, resuelto = ? WHERE id = ? AND estado = 'PENDIENTE'").bind(limpio(data.nota), foto, new Date().toISOString(), id).run();
          return r.meta.changes ? json({ success: true }) : json({ success: false, error: "Esa devolución ya se resolvió." }, 409);
        }
        if (action === "saldo_devolver" || action === "saldo_ajuste") {
          const c = await env.DB.prepare("SELECT celular FROM clientes WHERE celular = ?").bind(str(data.celular)).first(), monto = Number(data.monto), nota = limpio(data.nota);
          if (!c) return json({ success: false, error: "No hay un cliente con ese celular." }, 400);
          if (!Number.isInteger(monto) || !monto || Math.abs(monto) > 5000000 || (action === "saldo_devolver" && monto < 0)) return json({ success: false, error: "Valor inválido." }, 400);
          if (action === "saldo_ajuste" && nota.length < 3) return json({ success: false, error: "Escribe el motivo: el cliente lo ve en sus movimientos." }, 400);
          const ok = action === "saldo_devolver" ? await crearDevolucion(refDe("DEV-", data.idem), c.celular, monto, { nota }, "PAGADA") : await fijarSaldo(c.celular, "AJUSTE", refDe("AJ-", data.idem), monto, nota);
          return ok ? json({ success: true, saldo: await saldoDe(c.celular) }) : json({ success: false, error: "El saldo del cliente no alcanza, o ya quedó guardado." }, 409);
        }

        // Enviar al proveedor lo que esperaba al admin (o intentarlo otra vez)
        if (action === "auto_enviar") {
          await prepararAuto(env);
          const nro = str(data.numero_orden), pref = nro.split("-")[0];
          if (!SERVICES[pref]) return json({ success: false, error: "Pedido no válido." }, 400);
          const espera = await env.DB.prepare("SELECT motivo FROM auto_pedidos WHERE numero_orden = ? AND estado IN ('APROBAR', 'REVISAR', 'SIN_SALDO')").bind(nro).first();
          // Pago por llave: si el dueño lo aprueba es porque ya vio la plata, así que queda Pagado.
          const cobrado = async () => { if (espera && str(espera.motivo).startsWith("Pago por llave")) await env.DB.batch([
            env.DB.prepare("UPDATE " + SERVICES[pref].table + " SET pago = 'Pagado' WHERE numero_orden = ?").bind(nro),
            env.DB.prepare("UPDATE cuentas_movimientos SET pagado = 'PAGADO' WHERE external_key = ?").bind(pref + ":" + nro)]); };
          if (espera && await esimDelInventario(pref, nro, "Enviar al proveedor")) { await cobrado(); return json({ success: true, inventario: true }); }
          const a = await env.DB.prepare("UPDATE auto_pedidos SET estado = 'COLA', motivo = '', actualizado = ? WHERE numero_orden = ? AND estado IN ('APROBAR', 'REVISAR', 'SIN_SALDO')").bind(new Date().toISOString(), nro).run();
          if (!a.meta || !a.meta.changes) return json({ success: false, error: "Ese pedido ya salió o ya lo atendiste." }, 409);
          await cobrado();
          await enProceso(pref, nro);
          return json({ success: true });
        }
        if (action === "rentas_modo") {
          if (!["AUTO", "ONLINE", "OFFLINE"].includes(data.modo)) return json({ success: false, error: "Modo no válido." }, 400);
          await prepararAuto(env);
          // AUTO solo suelta las que van por la API; «todas» ONLINE u OFFLINE también cambia las manuales.
          const { tools, manual } = (await apagados(env)).rentas, Q = (q, ...v) => env.DB.prepare(q).bind(...v);
          await env.DB.batch([Q("INSERT OR REPLACE INTO auto_config (k, v) VALUES ('rent_modo', ?)", data.modo),
            Q("DELETE FROM auto_config WHERE k IN (SELECT 'off_RENT_' || value FROM json_each(?))", JSON.stringify(data.modo === "AUTO" ? tools.filter(n => !manual.includes(n)) : tools)),
            ...(data.modo === "OFFLINE" ? manual.map(n => Q("INSERT OR REPLACE INTO auto_config (k, v) VALUES (?, '1')", "off_RENT_" + n)) : [])]);
          return json({ success: true });
        }
        // Formas de pago: guardar (nueva o editada), borrar y ordenar. Solo el dueño (no están en SOCIO_HACE).
        if (action === "metodo_guardar") {
          await prepararMetodos(env);
          const id = Number(data.id) || 0, nombre = str(data.nombre).trim().slice(0, 40), color = /^#[0-9a-f]{6}$/i.test(str(data.color)) ? str(data.color) : "#334155";
          if (nombre.length < 2) return json({ success: false, error: "Escribe el nombre de la forma de pago." }, 400);
          const img = (k, max) => {
            if (data["quitar_" + k]) return { v: null };
            const v = str(data[k]);
            if (!v) return null;
            if (!IMG_PAGO.test(v)) throw new Error("La imagen debe ser PNG, JPG o WEBP.");
            if (v.length > max) throw new Error(k === "qr" ? "El QR pesa mucho: usa una imagen más pequeña (menos de 700 KB)." : "El logo pesa mucho: usa una imagen más pequeña (menos de 250 KB).");
            return { v };
          };
          let logo, qr;
          try { logo = img("logo", 350000); qr = img("qr", 950000); } catch (e) { return json({ success: false, error: e.message }, 400); }
          const campos = { nombre, dato: str(data.dato).trim().slice(0, 120), titular: str(data.titular).trim().slice(0, 80), nota: str(data.nota).trim().slice(0, 200), color, activo: data.activo === false ? 0 : 1, actualizado: new Date().toISOString() };
          if (logo) campos.logo = logo.v;
          if (qr) campos.qr = qr.v;
          if (id) {
            const ks = Object.keys(campos);
            const r = await env.DB.prepare("UPDATE metodos_pago SET " + ks.map(k => k + " = ?").join(", ") + " WHERE id = ?").bind(...ks.map(k => campos[k]), id).run();
            if (!r.meta.changes) return json({ success: false, error: "Esa forma de pago ya no existe." }, 404);
            return json({ success: true, id });
          }
          const mx = await env.DB.prepare("SELECT COALESCE(MAX(orden), 0) + 1 n FROM metodos_pago").first();
          campos.orden = mx.n;
          const ks = Object.keys(campos);
          const r = await env.DB.prepare("INSERT INTO metodos_pago (" + ks.join(", ") + ") VALUES (" + ks.map(() => "?").join(", ") + ")").bind(...ks.map(k => campos[k])).run();
          return json({ success: true, id: r.meta.last_row_id });
        }
        if (action === "metodo_borrar") {
          await prepararMetodos(env);
          await env.DB.prepare("DELETE FROM metodos_pago WHERE id = ?").bind(Number(data.id) || 0).run();
          return json({ success: true });
        }
        if (action === "metodos_orden") {
          await prepararMetodos(env);
          const ids = (Array.isArray(data.ids) ? data.ids : []).map(Number).filter(Boolean).slice(0, 50);
          if (ids.length) await env.DB.batch(ids.map((x, i) => env.DB.prepare("UPDATE metodos_pago SET orden = ? WHERE id = ?").bind(i + 1, x)));
          return json({ success: true });
        }
        if (action === "servicio_online") {
          const sec = str(data.seccion), n = str(data.servicio), lista = sec === "ORD" ? PRECIOS_REGISTRO : sec === "ESIM" ? PRECIOS_ESIM : {};
          const rentas = sec === "RENT" ? (await apagados(env)).rentas : null;
          if (!(rentas ? rentas.tools : conPrecio(lista)).includes(n) || typeof data.online !== "boolean") return json({ success: false, error: "Servicio no válido." }, 400);
          await prepararAuto(env);
          const k = "off_" + sec + "_" + n;
          // Una renta de la API se queda como la puso el admin, aunque la API cambie, hasta que vuelva a tocar un botón de «todas».
          if (rentas && !rentas.manual.includes(n)) await env.DB.prepare("INSERT OR REPLACE INTO auto_config (k, v) VALUES (?, ?)").bind(k, data.online ? "0" : "1").run();
          else if (data.online) await env.DB.prepare("DELETE FROM auto_config WHERE k = ?").bind(k).run();
          else await env.DB.prepare("INSERT OR REPLACE INTO auto_config (k, v) VALUES (?, '1')").bind(k).run();
          return json({ success: true });
        }
        // Recargo manual de Bold: % que se suma al cobro en línea (0 = sin recargo, máximo 20).
        if (action === "bold_recargo") {
          const pct = Math.round(num(String(data.pct ?? "").replace(",", ".")) * 100) / 100;
          if (!(pct >= 0 && pct <= 20)) return json({ success: false, error: "El recargo va de 0 a 20 %." }, 400);
          await prepararAuto(env);
          await env.DB.prepare("INSERT OR REPLACE INTO auto_config (k, v) VALUES ('bold_recargo', ?)").bind(String(pct)).run();
          enSegundoPlano(avisoTelegram(pct > 0 ? "💳 *Recargo de Bold:* " + String(pct).replace(".", ",") + " % sobre el precio al pagar en línea." : "💳 *Recargo de Bold quitado:* se cobra el precio normal."));
          return json({ success: true, recargo: pct });
        }
        // Recargo de Bold para clientes CEO (su precio no deja ganancia, así que la comisión la cubren ellos).
        if (action === "bold_recargo_ceo") {
          const pct = Math.round(num(String(data.pct ?? "").replace(",", ".")) * 100) / 100;
          if (!(pct >= 0 && pct <= 20)) return json({ success: false, error: "El recargo va de 0 a 20 %." }, 400);
          await prepararAuto(env);
          await env.DB.prepare("INSERT OR REPLACE INTO auto_config (k, v) VALUES ('bold_recargo_ceo', ?)").bind(String(pct)).run();
          return json({ success: true, recargo_ceo: pct });
        }
        // Membresía CEO: solo el dueño (no está en SOCIO_HACE).
        if (action === "toggle_ceo") {
          const id = str(data.id);
          if (!id) return json({ success: false, error: "ID requerido" }, 400);
          await prepararClientes(env);
          const v = data.is_ceo ? 1 : 0, c = await env.DB.prepare("SELECT nombre, celular FROM clientes WHERE id = ?").bind(id).first();
          if (!c) return json({ success: false, error: "Cliente no encontrado." }, 404);
          await env.DB.prepare("UPDATE clientes SET is_ceo = ? WHERE id = ?").bind(v, id).run();
          enSegundoPlano(avisoTelegram((v ? "👑 *Nuevo cliente CEO:* " : "👑 *Ya no es CEO:* ") + (c.nombre || "") + " (" + c.celular + ")" + (v ? "\nPaga el precio del proveedor." : "")));
          if (v) enSegundoPlano(enviarPush(env, c.celular, { tipo: "ceo" }));
          return json({ success: true, id, is_ceo: v });
        }
        if (action === "promo_guardar") {
          const p = Number(data.pct);
          if (!Number.isInteger(p) || p < 0 || p > 100) return json({ success: false, error: "El descuento va de 1 a 100." }, 400);
          await prepararAuto(env);
          await env.DB.prepare("INSERT OR REPLACE INTO auto_config (k, v) VALUES ('promo', ?)").bind(String(p)).run();
          return json({ success: true, pct: p });
        }
        if (action === "aviso_guardar") {
          await prepararAviso(env);
          if (data.img) {
            const x = /^data:image\/jpeg;base64,(\/9j\/[A-Za-z0-9+/]+={0,2})$/.exec(String(data.img));
            if (!x || x[1].length > 1200000) return json({ success: false, error: "Esa imagen no sirve. Prueba con otra." }, 400);
            await env.DB.batch([env.DB.prepare("INSERT INTO aviso_web (img, creado) VALUES (?, ?)").bind(x[1], new Date().toISOString()), env.DB.prepare("DELETE FROM aviso_web WHERE id < (SELECT MAX(id) FROM aviso_web)")]);
          } else {
            const r = await env.DB.prepare("UPDATE aviso_web SET activo = ? WHERE id = (SELECT MAX(id) FROM aviso_web)").bind(data.ver ? 1 : 0).run();
            if (!r.meta.changes) return json({ success: false, error: "Primero elige una imagen." }, 400);
          }
          return json({ success: true });
        }
        if (action === "llave_activa") {
          await prepararAuto(env);
          await env.DB.prepare("INSERT OR REPLACE INTO auto_config (k, v) VALUES ('llave_activa', ?)").bind(data.activo ? "1" : "0").run();
          enSegundoPlano(enviarPush(env, ADMIN_PUSH, { tipo: "admin_bold", encendido: modoBC ? "1" : "0" }).catch(() => {}));
          enSegundoPlano(avisoTelegram(data.activo ? "🔑 *Llave ENCENDIDA*: los clientes pueden pagar por llave y tú apruebas." : "✋ *Llave APAGADA*: ya no sale al hacer un pedido."));
          return json({ success: true, llave: !!data.activo });
        }
        if (action === "bold_activo") {
          if (!modoB) return json({ success: false, error: "Bold no tiene llaves en Cloudflare." }, 400);
          await prepararAuto(env);
          await env.DB.prepare("INSERT OR REPLACE INTO auto_config (k, v) VALUES ('bold_activo', ?)").bind(data.activo ? "1" : "0").run();
          // La app Admin se pone al día al instante (aviso silencioso, sin sonido)
          enSegundoPlano(enviarPush(env, ADMIN_PUSH, { tipo: "admin_bold", encendido: data.activo ? "1" : "0" }).catch(() => {}));
          enSegundoPlano(avisoTelegram(data.activo ? "💳 *Bold ENCENDIDO*: los clientes pagan en línea y el pedido sale solo." : "✋ *Bold APAGADO*: los clientes pagan con comprobante y tú apruebas cada pedido."));
          return json({ success: true, encendido: !!data.activo });
        }
        // Qué servicio de HeartUnlocks compra cada renta (o MANUAL). El precio de venta no cambia.
        if (action === "api_renta") {
          const n = str(data.tool), sid = str(data.sid), { apis, rentas } = await mapaApis(env);
          if (!apis || !TOOLS_RENTA[n] || !TOOLS_RENTA[n][0]) return json({ success: false, error: "Renta no válida." }, 400);
          if (sid !== "MANUAL") {
            const x = apis.servicios.find(y => y.sid === sid), pide = apis.pide[n] || [];
            if (!x || !(x.costo > 0)) return json({ success: false, error: "Ese servicio ya no está en HeartUnlocks." }, 400);
            const falta = x.pide.filter(p => !pide.includes(p));
            if (falta.length) return json({ success: false, error: "Ese servicio pide " + falta.join(" y ") + " y la página no se lo pregunta al cliente: no saldría solo." }, 400);
            const rate = await tasaUsdCop(), venta = calcularRenta(n, (await alzas(env)).RENT, rate);
            if (x.costo * rate >= venta) return json({ success: false, error: "Perderías: te cuesta " + x.costo + " USD y la vendes en $" + venta.toLocaleString("es-CO") + "." }, 400);
          }
          if (sid === "MANUAL") delete rentas[n]; else rentas[n] = sid;
          const api = JSON.parse(((await env.DB.prepare("SELECT v FROM auto_config WHERE k = 'rent_api'").first()) || {}).v || "null");
          await env.DB.batch([env.DB.prepare("INSERT OR REPLACE INTO auto_config (k, v) VALUES (?, ?)").bind("api_RENT_" + n, sid),
            ...(api ? [env.DB.prepare("INSERT OR REPLACE INTO auto_config (k, v) VALUES ('rent_api', ?)").bind(JSON.stringify({ ...api, tools: Object.keys(rentas) }))] : [])]);
          return json({ success: true });
        }
        // Precio de venta que pone el dueño (en pesos, múltiplo de 100). Vacío = vuelve al precio de la lista con sus alzas.
        // No deja vender por debajo de lo que cuesta en el proveedor con el dólar de hoy.
        if (action === "set_precio") {
          const sec = str(data.seccion), n = str(data.servicio), lista = sec === "ORD" ? PRECIOS_REGISTRO : sec === "ESIM" ? PRECIOS_ESIM : sec === "RENT" ? TOOLS_RENTA : null;
          if (!lista || !(n in lista) || !(sec === "RENT" ? lista[n][0] : lista[n])) return json({ success: false, error: "Servicio no válido." }, 400);
          await prepararAuto(env);
          const k = "venta_" + sec + "_" + n;
          if (data.precio === null || data.precio === "") { await env.DB.prepare("DELETE FROM auto_config WHERE k = ?").bind(k).run(); return json({ success: true }); }
          const cop = Number(String(data.precio).replace(/[$\s.,]/g, ""));
          if (!Number.isInteger(cop) || cop < 1000 || cop > 5000000 || cop % 100) return json({ success: false, error: "Escribe el precio en pesos, redondo a 100. Por ejemplo 26.000." }, 400);
          const { apis, rentas } = await mapaApis(env), rate = await tasaUsdCop();
          const x = !apis ? null : sec === "RENT" ? apis.servicios.find(y => y.sid === rentas[n]) : (apis[sec] || []).find(y => y.n === n);
          if (x && x.costo > 0 && x.costo * rate >= cop) return json({ success: false, error: "Perderías: te cuesta " + x.costo + " USD (unos $" + Math.ceil(x.costo * rate).toLocaleString("es-CO") + ")." }, 400);
          const a = await env.DB.prepare("SELECT v FROM auto_config WHERE k = ?").bind("costo_" + sec + "_" + n).first(), c = a ? JSON.parse(a.v) : {};
          await env.DB.prepare("INSERT OR REPLACE INTO auto_config (k, v) VALUES (?, ?)").bind(k, JSON.stringify({ cop, alza: Number(sec === "RENT" ? c.usd : c.cop) || 0, t: new Date().toISOString() })).run();
          return json({ success: true, precio: cop });
        }
        if (action === "auto_config") {
          if (!SERVICES[str(data.seccion)]) return json({ success: false, error: "Sección no válida." }, 400);
          await prepararAuto(env);
          await env.DB.prepare("INSERT OR REPLACE INTO auto_config (k, v) VALUES (?, ?)").bind("activo_" + str(data.seccion), data.activo ? "1" : "0").run();
          return json({ success: true });
        }

        // Inventario de eSIM para la entrega automática
        if (action === "add_esim_inventario") {
          await prepararBold(env);
          const op = opEsim(data.operador);
          if (!(op in PRECIOS_ESIM)) return json({ success: false, error: "Operador no reconocido." }, 400);
          let qr = null;
          if (data.qrBase64) {
            const s = await subirImagen(data.qrBase64);
            if (!s.url) return json({ success: false, error: s.error || "No se pudo subir el QR." }, 502);
            qr = s.url;
          } else qr = /^https:\/\//.test(str(data.qr_url)) ? str(data.qr_url) : null;
          if (!qr) return json({ success: false, error: "Falta la foto del QR." }, 400);
          const numero = limpio(data.numero) || null;
          await env.DB.prepare("INSERT INTO esim_inventario (operador, qr_url, numero, estado, creado) VALUES (?, ?, ?, 'DISPONIBLE', ?)")
            .bind(op, qr, numero, new Date().toISOString()).run();
          const entregadas = await entregarPendientesInventario(op);
          const q = await env.DB.prepare("SELECT COUNT(*) AS n FROM esim_inventario WHERE operador = ? AND estado = 'DISPONIBLE'").bind(op).first();
          return json({ success: true, operador: op, disponibles: q ? q.n : 0, entregadas_pendientes: entregadas });
        }
        if (action === "delete_esim_inventario") {
          await prepararBold(env);
          const r = await env.DB.prepare("DELETE FROM esim_inventario WHERE id = ? AND estado = 'DISPONIBLE'").bind(parseInt(data.id, 10) || 0).run();
          return json({ success: !!(r.meta && r.meta.changes), error: r.meta && r.meta.changes ? undefined : "No se encontró (o ya se entregó)." });
        }

        // La app Admin guarda aquí su "dirección" de notificaciones para enterarse de cada pedido nuevo
        if (action === "register_admin_push" || action === "unregister_admin_push") {
          const token = str(data.token);
          if (token.length < 20 || token.length > 4096) return json({ success: false, error: "Token inválido." }, 400);
          await prepararTablaPush(env);
          if (action === "unregister_admin_push") {
            await env.DB.prepare("DELETE FROM push_tokens WHERE token = ?").bind(token).run();
          } else {
            await env.DB.prepare("INSERT INTO push_tokens (token, celular, actualizado) VALUES (?, ?, ?) ON CONFLICT(token) DO UPDATE SET celular = excluded.celular, actualizado = excluded.actualizado")
              .bind(token, ADMIN_PUSH, new Date().toISOString()).run();
          }
          return json({ success: true, push: !!env.FCM_SERVICE_ACCOUNT });
        }
        if (action === "test_admin_push") {
          let enviados = 0, errorPush = null;
          try { enviados = await enviarPush(env, ADMIN_PUSH, { tipo: "admin_prueba" }); }
          catch (e) { errorPush = e.message; }
          return json({ success: true, enviados, push_configurado: !!env.FCM_SERVICE_ACCOUNT, error_push: errorPush });
        }

        if (action === "toggle_vip") {
          const id = str(data.id);
          if (!id) return json({ success: false, error: "ID requerido" }, 400);
          const v = data.is_vip ? 1 : 0;
          // Si el admin le quita el VIP, el sistema no se lo vuelve a dar solo (hasta que el admin lo active).
          await env.DB.prepare("UPDATE clientes SET is_vip = ?, vip_bloqueado = ?, vip_desde = CASE WHEN ? = 1 THEN COALESCE(vip_desde, ?) ELSE vip_desde END WHERE id = ?")
            .bind(v, v ? 0 : 1, v, new Date().toISOString(), id).run();
          return json({ success: true, id, is_vip: v });
        }
        // Cliente de confianza: puede enviar pedidos y pagarlos después
        if (action === "toggle_pago_despues") {
          const id = str(data.id);
          if (!id) return json({ success: false, error: "ID requerido" }, 400);
          const v = data.pago_despues ? 1 : 0;
          await env.DB.prepare("UPDATE clientes SET pago_despues = ? WHERE id = ?").bind(v, id).run();
          return json({ success: true, id, pago_despues: v });
        }
        // Quita el bloqueo por fallar el PIN. No cambia el PIN ni quita el freno general de una conexión.
        if (action === "desbloquear_pin") {
          const c = await env.DB.prepare("SELECT celular FROM clientes WHERE id = ?").bind(str(data.id)).first();
          if (!c) return json({ success: false, error: "Cliente no encontrado." }, 404);
          await prepararPin(env);
          const num = str(c.celular);
          await env.DB.prepare("DELETE FROM pin_intentos WHERE k = ? OR (k LIKE 'e:%' AND substr(k, instr(k, '|') + 1) = ?)").bind("c:" + num, num).run();
          return json({ success: true });
        }
        if (action === "delete_client") {
          const borrado = await env.DB.prepare("SELECT celular FROM clientes WHERE id = ?").bind(str(data.id)).first();
          if (borrado && (await saldoDe(borrado.celular) > 0 || await env.DB.prepare("SELECT 1 FROM saldo_devoluciones WHERE celular = ? AND estado = 'PENDIENTE'").bind(str(borrado.celular)).first())) return json({ success: false, error: "Este cliente tiene saldo a favor o una devolución pendiente. Resuélvelo primero." }, 409);
          await env.DB.prepare("DELETE FROM clientes WHERE id = ?").bind(str(data.id)).run();
          if (borrado && borrado.celular) {
            await prepararTablaPush(env);
            await env.DB.prepare("DELETE FROM push_tokens WHERE celular = ?").bind(str(borrado.celular)).run();
          }
          return json({ success: true });
        }
        // Aviso de saldo pendiente: suma lo que el cliente no ha pagado (sin rechazados) y le manda un push
        if (action === "notify_debt") {
          const cel = str(data.celular);
          if (!cel) return json({ success: false, error: "celular requerido" }, 400);
          await prepararSaldo(env);
          let total = 0, servicios = 0;
          for (const sv of Object.values(SERVICES)) {
            const { results } = await env.DB.prepare("SELECT precio, pago, estado, " + SQL_USO + " FROM " + sv.table + " WHERE celular = ?").bind(cel).all();
            for (const o of results || []) {
              if (str(o.pago).toLowerCase() === "pagado" || str(o.estado).toLowerCase() === "rechazado") continue;
              total += num(o.precio) + o.uso;
              servicios++;
            }
          }
          const totalTexto = "$" + Math.round(total).toLocaleString("es-CO");
          if (!servicios) return json({ success: true, total: 0, total_texto: totalTexto, servicios: 0, enviados: 0, push_configurado: !!env.FCM_SERVICE_ACCOUNT });
          let enviados = 0, errorPush = null;
          try { enviados = await enviarPush(env, cel, { tipo: "deuda", total: totalTexto, cantidad: servicios }); }
          catch (e) { errorPush = e.message; console.error("Push deuda:", e); }
          return json({ success: true, total, total_texto: totalTexto, servicios, enviados,
                        push_configurado: !!env.FCM_SERVICE_ACCOUNT, error_push: errorPush });
        }
        if (action === "create_cuenta_movimiento") {
          const c = camposMov(data);
          const key = "MAN:" + c.origen.toLowerCase() + "|" + c.fecha + "|" + c.operador.toLowerCase() + "|" + c.detalle.toLowerCase();
          const ex = await env.DB.prepare(
            "SELECT id, origen, fecha, cliente, operador, detalle, venta FROM cuentas_movimientos WHERE external_key = ? OR (LOWER(operador) = LOWER(?) AND LOWER(COALESCE(detalle,'')) = LOWER(?) AND fecha = ? AND LOWER(cliente) = LOWER(?))"
          ).bind(key, c.operador, c.detalle, c.fecha, c.cliente).first();
          if (ex) return json({ success: false, duplicate: true, existing: ex, error: "Este servicio ya fue añadido (" + ex.origen + " · " + ex.operador + " · Cliente: " + ex.cliente + " · Fecha: " + ex.fecha + ")." }, 409);
          const id = str(data.id) || ("ZG-" + Date.now());
          await env.DB.prepare(`INSERT INTO cuentas_movimientos
            (id, external_key, origen, fecha, cliente, telefono, operador, detalle, costo, venta, moneda, usdt, estado, pagado)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(id, key, c.origen, c.fecha, c.cliente, c.telefono, c.operador, c.detalle,
            c.costo, c.venta, c.moneda, c.usdt, c.estado, c.pagado).run();
          return json({ success: true, movimiento: { id, external_key: key, ...c } });
        }
        if (action === "update_cuenta_movimiento") {
          const id = str(data.id);
          if (!id) return json({ success: false, error: "ID requerido" }, 400);
          await env.DB.prepare("UPDATE cuentas_movimientos SET " + SET_MOV + " WHERE id = ?").bind(...valsMov(camposMov(data)), id).run();
          return json({ success: true });
        }
        if (action === "delete_cuenta_movimiento") { await borrarMov(str(data.id)); return json({ success: true }); }
        if (action === "set_cuadre") {
          const cuenta = str(data.cuenta).toUpperCase(), monto = num(data.monto);
          if (!CUENTAS_CUADRE.includes(cuenta)) return json({ success: false, error: "Cuenta no válida." }, 400);
          if (!(monto >= 0) || monto > 1e10) return json({ success: false, error: "Escribe el saldo que ves en la cuenta." }, 400);
          await prepararCuadre(env);
          await env.DB.prepare("INSERT OR REPLACE INTO cuentas_saldos (cuenta, monto, t) VALUES (?, ?, ?)").bind(cuenta, cuenta === "BINANCE" ? Math.round(monto * 100) / 100 : Math.round(monto), new Date().toISOString()).run();
          return json({ success: true });
        }
        if (action === "create_cuenta_gasto") {
          await prepararCuadre(env);
          const g = { id: "EXP-" + Date.now(), fecha: /^\d{4}-\d{2}-\d{2}$/.test(str(data.fecha)) ? str(data.fecha) : hoy(), descripcion: limpio(data.descripcion), monto: Math.round(num(data.monto)) };
          if (!g.descripcion || !(g.monto > 0)) return json({ success: false, error: "Escribe qué fue y cuánto costó." }, 400);
          await env.DB.prepare("INSERT INTO cuentas_gastos (id, fecha, descripcion, monto) VALUES (?,?,?,?)").bind(g.id, g.fecha, g.descripcion, g.monto).run();
          return json({ success: true, gasto: g });
        }
        if (action === "delete_cuenta_gasto") {
          await prepararCuadre(env);
          await env.DB.prepare("DELETE FROM cuentas_gastos WHERE id = ?").bind(str(data.id)).run();
          return json({ success: true });
        }

        // ---------- Página de Cuentas (estilo Excel) ----------
        if (action === "add_cuenta_movimiento") {
          await prepararCuentas(env);
          const id = "ZG-" + Date.now() + "-" + rid();
          const c = camposCuenta(data.mov || {});
          const cols = ["id", "external_key"].concat(Object.keys(c));
          await env.DB.prepare("INSERT INTO cuentas_movimientos (" + cols.join(",") + ") VALUES (" + cols.map(() => "?").join(",") + ")")
            .bind(id, "MAN:" + id, ...Object.values(c)).run();
          return json({ success: true, movimiento: { id, external_key: "MAN:" + id, ...c } });
        }
        if (action === "patch_cuenta_movimiento") {
          await prepararCuentas(env);
          const id = str(data.id);
          const c = camposCuenta(data.campos || {}, true);
          if (!id || !Object.keys(c).length) return json({ success: false, error: "Nada que guardar." }, 400);
          await env.DB.prepare("UPDATE cuentas_movimientos SET " + Object.keys(c).map(k => k + "=?").join(", ") + " WHERE id = ?")
            .bind(...Object.values(c), id).run();
          // Si es un pedido de la web/app y cambió el pago, el pedido también cambia (y el cliente recibe el aviso)
          if (c.pagado) {
            const row = await env.DB.prepare("SELECT external_key FROM cuentas_movimientos WHERE id = ?").bind(id).first();
            const m = row && /^(ORD|ESIM|RENT):(.+)$/.exec(str(row.external_key));
            if (m) {
              const p = c.pagado === "PAGADO" ? "Pagado" : "No Pagado";
              const o = await env.DB.prepare("SELECT * FROM " + SERVICES[m[1]].table + " WHERE numero_orden = ?").bind(m[2]).first();
              if (o && !await ajustarAbono(o, { ...o, pago: p })) return YA_GASTO();
              await env.DB.prepare("UPDATE " + SERVICES[m[1]].table + " SET pago = ? WHERE numero_orden = ?").bind(p, m[2]).run();
              avisarCambio(SERVICES[m[1]], m[2]);
              revisarVipDeOrden(SERVICES[m[1]], m[2]);
            }
          }
          return json({ success: true });
        }
        if (action === "save_cuenta_registro") {
          await prepararCuentas(env);
          const hoja = str(data.hoja);
          if (!HOJAS_CUENTAS.includes(hoja)) return json({ success: false, error: "Hoja inválida." }, 400);
          const datos = JSON.stringify(data.datos && typeof data.datos === "object" ? data.datos : {});
          if (datos.length > 20000) return json({ success: false, error: "Registro demasiado grande." }, 400);
          const id = str(data.id).slice(0, 80) || (hoja.slice(0, 3).toUpperCase() + "-" + Date.now() + "-" + rid());
          await env.DB.prepare("INSERT INTO cuentas_registros (id, hoja, fecha, datos) VALUES (?,?,?,?) ON CONFLICT(id) DO UPDATE SET hoja = excluded.hoja, fecha = excluded.fecha, datos = excluded.datos")
            .bind(id, hoja, str(data.fecha).slice(0, 10) || hoy(), datos).run();
          return json({ success: true, id });
        }
        if (action === "delete_cuenta_registro") {
          await env.DB.prepare("DELETE FROM cuentas_registros WHERE id = ?").bind(str(data.id)).run();
          return json({ success: true });
        }
        // Importar el Excel o la página anterior. Cada fila trae un id fijo: importar dos veces no duplica.
        if (action === "import_cuentas") {
          await prepararCuentas(env);
          const lote = str(data.lote).replace(/[^\w-]/g, "").slice(0, 40);
          const movs = Array.isArray(data.movimientos) ? data.movimientos.slice(0, 5000) : [];
          const regs = Array.isArray(data.registros) ? data.registros.slice(0, 5000) : [];
          if (!lote) return json({ success: false, error: "Falta el lote." }, 400);
          const stmts = [];
          for (const m of movs) {
            const id = str(m.id).slice(0, 80);
            if (!id.startsWith("X-")) continue;
            const c = camposCuenta(m);
            const cols = ["id", "external_key", "lote"].concat(Object.keys(c));
            stmts.push(env.DB.prepare("INSERT OR IGNORE INTO cuentas_movimientos (" + cols.join(",") + ") VALUES (" + cols.map(() => "?").join(",") + ")")
              .bind(id, "IMP:" + id, lote, ...Object.values(c)));
          }
          for (const r of regs) {
            const id = str(r.id).slice(0, 80), hoja = str(r.hoja);
            if (!id.startsWith("X-") || !HOJAS_CUENTAS.includes(hoja) || hoja === "config") continue;
            const datos = JSON.stringify(r.datos && typeof r.datos === "object" ? r.datos : {});
            if (datos.length > 20000) continue;
            stmts.push(env.DB.prepare("INSERT OR IGNORE INTO cuentas_registros (id, hoja, fecha, datos, lote) VALUES (?,?,?,?,?)")
              .bind(id, hoja, str(r.fecha).slice(0, 10), datos, lote));
          }
          let nuevos = 0;
          for (let i = 0; i < stmts.length; i += 50) {
            const res = await env.DB.batch(stmts.slice(i, i + 50));
            for (const x of res) nuevos += (x.meta && x.meta.changes) || 0;
          }
          return json({ success: true, lote, recibidos: stmts.length, nuevos, repetidos: stmts.length - nuevos });
        }
        if (action === "delete_cuentas_lote") {
          await prepararCuentas(env);
          const lote = str(data.lote);
          if (!lote) return json({ success: false, error: "Falta el lote." }, 400);
          const a = await env.DB.prepare("DELETE FROM cuentas_movimientos WHERE lote = ?").bind(lote).run();
          const b = await env.DB.prepare("DELETE FROM cuentas_registros WHERE lote = ?").bind(lote).run();
          return json({ success: true, borrados: ((a.meta && a.meta.changes) || 0) + ((b.meta && b.meta.changes) || 0) });
        }
        // Reiniciar: borra todo lo de Cuentas y deja solo los pedidos que hay en Admin (web y app), recién copiados.
        if (action === "reset_cuentas") {
          if (str(data.confirmar) !== "REINICIAR") return json({ success: false, error: "Falta confirmar con la palabra REINICIAR." }, 400);
          await prepararCuentas(env);
          await env.DB.batch([
            env.DB.prepare("DELETE FROM cuentas_movimientos"),
            env.DB.prepare("DELETE FROM cuentas_eliminados"),
            env.DB.prepare("DELETE FROM cuentas_registros WHERE hoja <> 'config'"),
            env.DB.prepare("DELETE FROM cuentas_gastos"),
          ]);
          await sincronizarCuentas();
          const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM cuentas_movimientos").first();
          return json({ success: true, pedidos: (n && n.n) || 0 });
        }
        if (action === "probar_ia") {
          if (limitado("iatest:" + ip, 10, 600000)) return json({ success: false, error: "Espera un momento antes de probar otra vez." }, 429);
          return json({ success: true, pruebas: await probarIAs(env) });
        }
        if (action === "asistente_cuentas") {
          if (limitado("ia:" + ip, 60, 600000)) return json({ success: false, error: "Muchos mensajes seguidos. Espera un momento." }, 429);
          return await asistenteCuentas(data);
        }

        return json({ success: false, error: "Acción no válida" }, 400);
      }

      return new Response("Método no permitido", { status: 405, headers: cors });
    } catch (e) {
      // 429 y no 401: con 401 las páginas cierran la sesión del cliente.
      if (e instanceof PinBloqueado) return json({ success: false, error: "Demasiados intentos con el PIN. Espera un rato o escríbenos por WhatsApp." }, 429);
      console.error(e);
      return json({ success: false, error: "Error interno del servidor." }, 500);
    }
  }
}
