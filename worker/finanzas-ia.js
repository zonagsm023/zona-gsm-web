// IA de las finanzas del dueño (fase 2): revisa lo que entendió el robot, contesta preguntas como asesor,
// lee fotos de recibos y escucha notas de voz.
//
// Texto: primero Nemotron 3 Ultra (NVIDIA), si no responde Gemini y luego Groq. Fotos: Nemotron VL y luego Gemini.
// Voz: Whisper (Groq) y luego Gemini. (Orden según «Probar la IA» del 2026-12-18: Gemini tardaba más de 40 s.) Un modelo que falla se salta 30 minutos (fin_config «ia_estado»).
// Si ninguna IA responde, queda lo del robot: nunca se pierde un movimiento por culpa de la IA.

const IA_URL = { NVIDIA: "https://integrate.api.nvidia.com/v1", GEMINI: "https://generativelanguage.googleapis.com/v1beta", GROQ: "https://api.groq.com/openai/v1" };
const LLAVE = { NVIDIA: "NVIDIA_API_KEY", GEMINI: "GEMINI_API_KEY", GROQ: "GROQ_API_KEY" };

export const MODELOS = {
  texto: [
    { p: "NVIDIA", m: "nvidia/nemotron-3-ultra-550b-a55b", nombre: "Nemotron 3 Ultra" },
    { p: "GEMINI", m: "gemini-flash-latest", nombre: "Gemini Flash" },
    { p: "GROQ", m: "openai/gpt-oss-120b", nombre: "GPT-OSS 120B (Groq)" },
  ],
  foto: [
    { p: "NVIDIA", m: "nvidia/nemotron-3.5-super-vl-120b-a12b", nombre: "Nemotron 3.5 Super VL" },
    { p: "GEMINI", m: "gemini-flash-latest", nombre: "Gemini Flash" },
  ],
  voz: [
    { p: "GROQ", m: "whisper-large-v3-turbo", nombre: "Whisper (Groq)", whisper: true },
    { p: "GEMINI", m: "gemini-flash-latest", nombre: "Gemini Flash" },
  ],
};
const MALO_MS = 30 * 60000;

const str = (v) => String(v == null ? "" : v).trim();
const corto = (s, n = 140) => str(s).replace(/\s+/g, " ").slice(0, n);
async function leerEstado(env) {
  try { const r = await env.DB.prepare("SELECT v FROM fin_config WHERE k = 'ia_estado'").first(); return r ? JSON.parse(r.v) : {}; } catch (_) { return {}; }
}
async function guardarEstado(env, e) {
  try { await env.DB.prepare("INSERT OR REPLACE INTO fin_config (k, v) VALUES ('ia_estado', ?)").bind(JSON.stringify(e)).run(); } catch (_) { /* no importa */ }
}

// Explica en pocas palabras por qué no respondió (sin datos privados).
function motivo(status, texto) {
  let m = str(texto);
  try { const j = JSON.parse(m), e = Array.isArray(j) ? j[0] && j[0].error : j.error; m = (e && (e.message || e.status)) || j.detail || j.message || m; if (typeof m !== "string") m = JSON.stringify(m); } catch (_) { /* texto plano */ }
  m = corto(m, 120);
  if (status === 429 || /quota|rate.?limit|RESOURCE_EXHAUSTED|too many/i.test(m)) return "sin cupo gratis por ahora";
  if (status === 401 || status === 403 || /api.?key|unauthori|PERMISSION_DENIED/i.test(m)) return "clave rechazada";
  if (status === 404) return "ese modelo ya no está";
  return status + " " + m;
}
const sinPensar = (t) => str(t).replace(/<think>[\s\S]*?<\/think>/gi, "").replace(/^[\s\S]*<\/think>/i, "").trim();

// Un pedido a un modelo. pedido = { sys, turnos: [{ yo, texto }], json, imagen: { mime, b64 }, audio: { mime, b64 } }
async function llamar(env, mod, pedido, espera) {
  const key = env[LLAVE[mod.p]];
  const t0 = Date.now(), señal = AbortSignal.timeout(espera);
  let r;
  if (mod.whisper) {
    const fd = new FormData();
    const bin = Uint8Array.from(atob(pedido.audio.b64), (c) => c.charCodeAt(0));
    fd.append("file", new Blob([bin], { type: pedido.audio.mime }), "nota.ogg");
    fd.append("model", mod.m); fd.append("language", "es"); fd.append("response_format", "json");
    r = await fetch(IA_URL.GROQ + "/audio/transcriptions", { method: "POST", headers: { Authorization: "Bearer " + key }, body: fd, signal: señal });
    if (r.ok) return { texto: str((await r.json()).text), seg: (Date.now() - t0) / 1000 };
    throw new Error(motivo(r.status, await r.text()));
  }
  if (mod.p === "GEMINI") {
    const partes = (t) => {
      const l = [{ text: t.texto }];
      if (t.yo && t.ultimo && pedido.imagen) l.push({ inline_data: { mime_type: pedido.imagen.mime, data: pedido.imagen.b64 } });
      if (t.yo && t.ultimo && pedido.audio) l.push({ inline_data: { mime_type: pedido.audio.mime, data: pedido.audio.b64 } });
      return l;
    };
    const turnos = pedido.turnos.map((t, i) => ({ ...t, ultimo: i === pedido.turnos.length - 1 }));
    const cfg = { temperature: 0.2 };
    if (pedido.json) cfg.responseMimeType = "application/json";
    r = await fetch(IA_URL.GEMINI + "/models/" + mod.m + ":generateContent?key=" + encodeURIComponent(key), {
      method: "POST", headers: { "Content-Type": "application/json" }, signal: señal,
      body: JSON.stringify({ systemInstruction: { parts: [{ text: pedido.sys }] }, generationConfig: cfg, contents: turnos.map((t) => ({ role: t.yo ? "user" : "model", parts: partes(t) })) }),
    });
    if (r.ok) {
      const p = ((((await r.json()).candidates || [])[0] || {}).content || {}).parts || [];
      return { texto: sinPensar(p.filter((x) => !x.thought).map((x) => x.text || "").join("")), seg: (Date.now() - t0) / 1000 };
    }
    throw new Error(motivo(r.status, await r.text()));
  }
  // NVIDIA y Groq hablan como OpenAI. Primero con las opciones (JSON y sin «pensar en voz alta»); si el modelo no las acepta, sin ellas.
  const mensajes = [{ role: "system", content: pedido.sys }].concat(pedido.turnos.map((t, i) => {
    if (t.yo && i === pedido.turnos.length - 1 && pedido.imagen) return { role: "user", content: [{ type: "text", text: t.texto }, { type: "image_url", image_url: { url: "data:" + pedido.imagen.mime + ";base64," + pedido.imagen.b64 } }] };
    return { role: t.yo ? "user" : "assistant", content: t.texto };
  }));
  for (const completo of [true, false]) {
    const cuerpo = { model: mod.m, messages: mensajes, temperature: 0.2, max_tokens: 3000 };
    if (completo) { if (pedido.json) cuerpo.response_format = { type: "json_object" }; if (mod.p === "NVIDIA") cuerpo.chat_template_kwargs = { enable_thinking: false }; }
    r = await fetch(IA_URL[mod.p] + "/chat/completions", { method: "POST", signal: señal, headers: { "Content-Type": "application/json", Authorization: "Bearer " + key }, body: JSON.stringify(cuerpo) });
    if (r.ok) return { texto: sinPensar((((await r.json()).choices || [])[0] || {}).message?.content), seg: (Date.now() - t0) / 1000 };
    if (r.status === 400 && completo) continue;
    throw new Error(motivo(r.status, await r.text()));
  }
}

// Prueba los modelos en orden hasta que uno responda. presupuesto = milisegundos en total.
export async function pedirIA(env, tipo, pedido, presupuesto = 45000, valida = (t) => !!t) {
  const lista = MODELOS[tipo].filter((m) => env[LLAVE[m.p]]);
  if (!lista.length) throw new Error("No hay claves de IA en el Worker.");
  const est = await leerEstado(env), malos = est.malos || {}, ahora = Date.now();
  const orden = lista.filter((m) => !(malos[m.m] > ahora - MALO_MS)).concat(lista.filter((m) => malos[m.m] > ahora - MALO_MS));
  const inicio = Date.now(), errores = [];
  for (const [i, mod] of orden.entries()) {
    const queda = presupuesto - (Date.now() - inicio);
    if (queda < 5000) break;
    // El primero no se puede comer todo el tiempo: deja espacio para que otro responda.
    const espera = i < orden.length - 1 ? Math.min(queda - 4000, Math.max(15000, Math.round(presupuesto * 0.55))) : queda;
    try {
      const r = await llamar(env, mod, pedido, espera);
      if (!valida(r.texto)) throw new Error("respuesta ilegible");
      if (malos[mod.m]) delete malos[mod.m];
      est.malos = malos; est.ultimo = { modelo: mod.nombre, seg: Math.round(r.seg * 10) / 10, t: new Date().toISOString(), tipo };
      await guardarEstado(env, est);
      return { texto: r.texto, modelo: mod.nombre, seg: Math.round(r.seg * 10) / 10 };
    } catch (e) {
      const m = /abort|timeout/i.test(String(e.name) + String(e.message)) ? "tardó demasiado" : corto(e.message, 120);
      errores.push(mod.nombre + ": " + m);
      malos[mod.m] = Date.now();
    }
  }
  est.malos = malos; await guardarEstado(env, est);
  throw new Error(errores.join(" · ") || "no alcanzó el tiempo");
}

export function leerJson(texto) {
  const c = sinPensar(texto).replace(/^```(json)?\s*/i, "").replace(/\s*```$/, "").trim();
  try { return JSON.parse(c); } catch (_) { /* busca el JSON dentro del texto */ }
  try { return JSON.parse(c.match(/\{[\s\S]*\}/)[0]); } catch (_) { return null; }
}

// Botón «Probar la IA»: una pregunta mínima a cada modelo, todos a la vez.
export async function probarIA(env) {
  const vistos = new Set(), lista = [];
  for (const tipo of ["texto", "foto", "voz"]) for (const m of MODELOS[tipo]) if (!vistos.has(m.m) && !m.whisper) { vistos.add(m.m); lista.push({ ...m, tipo }); }
  const res = await Promise.all(lista.map(async (m) => {
    if (!env[LLAVE[m.p]]) return { modelo: m.nombre, uso: m.tipo, ok: false, detalle: "falta la clave " + LLAVE[m.p] };
    const t0 = Date.now();
    try {
      const r = await llamar(env, m, { sys: "Responde solo JSON.", turnos: [{ yo: true, texto: 'Responde exactamente {"ok":true}' }], json: true }, 40000);
      return { modelo: m.nombre, uso: m.tipo, ok: !!leerJson(r.texto), seg: Math.round((Date.now() - t0) / 100) / 10, detalle: leerJson(r.texto) ? "" : "respondió raro" };
    } catch (e) { return { modelo: m.nombre, uso: m.tipo, ok: false, seg: Math.round((Date.now() - t0) / 100) / 10, detalle: /abort|timeout/i.test(e.name + e.message) ? "tardó demasiado" : corto(e.message, 100) }; }
  }));
  const est = await leerEstado(env); est.malos = est.malos || {};
  for (const [i, r] of res.entries()) { if (r.ok) delete est.malos[lista[i].m]; }
  await guardarEstado(env, est);
  return res;
}
export async function ultimoModelo(env) { return (await leerEstado(env)).ultimo || null; }

// ---------------------------------------------------------------- instrucciones
const hoyCo = () => new Date(Date.now() - 5 * 3600000).toISOString().slice(0, 10);
const QUIEN_DUENO = "Victor, dueño de Zona GSM";
const quienEs = (q) => q ? q.nombre + ", socio inversionista de Zona GSM" : QUIEN_DUENO;
const nombreDe = (q) => q ? q.nombre : "Victor";
export function sistemaRevisar({ categorias, deudas, reglas, ejemplos, foto, quien }) {
  const cats = Object.entries(categorias).map(([tipo, a]) => tipo + ": " + Object.entries(a).map(([amb, l]) => amb + " [" + l.join(", ") + "]").join(" · ")).join("\n");
  return [
    "Eres la IA que revisa el robot de finanzas de " + quienEs(quien) + " (servicios de celulares en Colombia: liberaciones, FRP, cuentas Google/iCloud, reparaciones y servicios remotos con paneles y herramientas que se pagan en dólares). Hoy es " + hoyCo() + ".",
    foto ? "Te llega una FOTO (recibo, factura o pantallazo de Bold, Nequi, Bancolombia o Binance) y quizá un texto. Lee el valor TOTAL, la fecha y de qué cuenta salió o a cuál entró (por el diseño de la app o el texto). Si es plata que él recibió, es INGRESO." : "Te llega lo que él escribió o dijo por voz y lo que entendió el robot.",
    'Devuelve SOLO este JSON: {"pregunta":false,"movimientos":[{"tipo":"GASTO","ambito":"PERSONAL","categoria":"Comida","cuenta":"NEQUI","destino":null,"monto":15000,"nota":"almuerzo","fecha":"' + hoyCo() + '"}],"duda":"","comentario":""}',
    "Reglas:",
    "- pregunta=true si es una pregunta, un pedido de consejo o algo que no es un movimiento de plata; entonces movimientos=[].",
    "- tipo: GASTO, INGRESO o TRASLADO. ambito: PERSONAL o NEGOCIO. cuenta y destino: BOLD (cuenta del negocio: ahí llegan los pagos de las dos webs), NEQUI (personal), BANCOLOMBIA, EFECTIVO, BINANCE, AHORRO o null.",
    "- Usa SOLO estas categorías:\n" + cats,
    "- Para un pago de deuda usa la categoría \"Deuda: <nombre>\" con uno de estos nombres: " + (deudas.length ? deudas.join(", ") : "(no hay deudas anotadas, usa \"Deuda\")") + ".",
    "- Pesos colombianos: «40 mil»=40000, «1,2 millones»=1200000, «una luca»=1000, «una barra»=1000000. Un número menor a 1000 sin «usd» o «dólares» va en miles (almuerzo 15 = 15000). Lo que esté en dólares o USDT va en BINANCE con el monto en dólares.",
    "- AHORRO solo recibe traslados: categoría \"Ahorro\", destino \"AHORRO\". Un traslado necesita cuenta y destino distintos.",
    "- Si no se sabe la cuenta deja cuenta null: NO la inventes. Nunca inventes movimientos ni montos.",
    "- Si el robot lo entendió bien, devuélvelo igual. Si algo está mal, corrígelo.",
    "- nota: corta, qué fue (máximo 80 letras). fecha: AAAA-MM-DD (hoy si no dice otra).",
    "- comentario: una frase corta en español sencillo SOLO si corregiste algo importante; si no, \"\".",
    "- duda: si falta algo importante que no sea la cuenta, pregúntalo corto; si no, \"\".",
    reglas.length ? "REGLAS DE " + nombreDe(quien).toUpperCase() + " (mandan sobre todo lo demás):\n" + reglas.map((r) => "- " + r).join("\n") : "",
    ejemplos.length ? "EJEMPLOS QUE " + nombreDe(quien).toUpperCase() + " CORRIGIÓ A MANO (aprende de ellos):\n" + ejemplos.map((e) => "«" + e.texto + "» → " + JSON.stringify(e.movs)).join("\n") : "",
  ].filter(Boolean).join("\n");
}
export function sistemaAsesor({ reglas, datos, quien }) {
  return [
    "Eres el asesor financiero personal de " + quienEs(quien) + " (servicios de celulares en Colombia). Hoy es " + hoyCo() + ".",
    "Hablas en español sencillo de Colombia, corto y directo. Nada de palabras en inglés.",
    "Sé sincero y realista: si va mal, díselo con números; si va bien, también. Su meta es salir de deudas, ahorrar y hacer crecer el negocio.",
    "Usa SOLO los datos de abajo. Si falta un dato, dilo y dile qué anotar. No inventes cifras. Haz las cuentas con cuidado.",
    "Nunca mueves plata ni prometes hacerlo: solo aconsejas y él decide.",
    "Máximo 8 líneas, salvo que pida detalle. Montos así: $ 1.250.000. Sin tablas ni markdown, solo texto y viñetas con •.",
    "Saldos: «monto» es lo que hay hoy en cada cuenta (BINANCE en dólares). mes: lo del mes en curso (fijos con lo que falta, deudas con la cuota del mes, ahorro con la meta). movs: los últimos movimientos. caja: el negocio (paneles en dólares, deudas con proveedores), si existe.",
    reglas.length ? "REGLAS Y DATOS QUE " + nombreDe(quien).toUpperCase() + " TE DIO:\n" + reglas.map((r) => "- " + r).join("\n") : "",
    "DATOS (JSON):\n" + JSON.stringify(datos),
  ].filter(Boolean).join("\n");
}
