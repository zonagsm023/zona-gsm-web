/* Zona GSM — pago en línea con Wompi (compartido por eSIM, No Registros y Rentas).
 * El pedido se crea en el Worker, el cliente paga en la pantalla de Wompi y al volver
 * esta página pregunta al Worker hasta que el pago queda confirmado (y la eSIM entregada). */
(function () {
  "use strict";
  var WORKER = "https://telegram-zonagsm.zonagsm023.workers.dev";
  var cacheDisp = {};

  function leerSesion() {
    try {
      var m = document.cookie.match(/(?:^|; )zg_cliente_v2=([^;]*)/);
      var s = m ? JSON.parse(decodeURIComponent(m[1])) : null;
      if (!s || !s.expiresAt || Date.now() > Number(s.expiresAt)) return null;
      var pin = String(s.pin || "").replace(/\D/g, ""), cel = String(s.celular || "").replace(/\D/g, "");
      return pin.length === 4 && cel.length === 10 ? { pin: pin, celular: cel } : null;
    } catch (e) { return null; }
  }
  function cop(n) { return "$" + Math.round(Number(String(n).replace(/[^\d]/g, "")) || 0).toLocaleString("es-CO"); }
  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }

  // Opciones de pago del cliente de la sesión (las decide el Worker):
  //   bold: paga en línea · ahora: descuento % pagando ya · despues: descuento % enviando sin pagar (null = no puede)
  //   cliente: { nombre, is_vip, servicios, vip_meta }
  var info = null, infoCel = "", ultimoO = null;

  function normalizar(d, conPin) {
    var bold = !!(d && d.bold);
    if (!conPin || !d || !("ahora" in d)) return { bold: bold, ahora: bold ? 0 : null, despues: bold ? null : 0, cliente: null };
    var n = function (v) { return v === null || v === undefined ? null : Number(v) || 0; };
    return { bold: bold, ahora: n(d.ahora), despues: n(d.despues), cliente: d.cliente || null };
  }

  function opciones(celular) {
    var ses = leerSesion();
    var cel = String(celular || (ses && ses.celular) || "").replace(/\D/g, "");
    var conPin = !!(ses && ses.celular === cel);
    var clave = cel + (conPin ? "+" : "");
    if (cacheDisp[clave] !== undefined) { info = cacheDisp[clave]; infoCel = cel; return Promise.resolve(info); }
    var url = WORKER + "?action=get_pagos_config&celular=" + encodeURIComponent(cel) + (conPin ? "&pin=" + encodeURIComponent(ses.pin) : "");
    return fetch(url)
      .then(function (r) { return r.json(); })
      .then(function (d) {
        var o = normalizar(d && d.success ? d : null, conPin);
        cacheDisp[clave] = o; info = o; infoCel = cel;
        setTimeout(function () { revisarFiestaVip(cel); refrescarPagina(); }, 0);
        return o;
      })
      .catch(function () { return { bold: false, ahora: null, despues: 0, cliente: null }; });
  }

  // ¿Este cliente puede pagar con Bold? (en modo pruebas solo los celulares de prueba)
  function disponible(celular) { return opciones(celular).then(function (o) { return o.bold; }); }

  // Descuento (%) que se le muestra al cliente: pagando en línea si puede, si no el de enviar el pedido.
  function pct() {
    var ses = leerSesion();
    if (!info || !ses || ses.celular !== infoCel) return 0;
    return info.bold ? (info.ahora || 0) : (info.despues || 0);
  }
  // Aplica un descuento (%) y redondea a la centena, igual que el Worker.
  function descontar(n, p) {
    if (p === undefined) p = pct();
    n = Number(n) || 0;
    return p > 0 ? Math.round(n * (100 - p) / 100 / 100) * 100 : n;
  }

  // La página vuelve a pintar precios y formulario cuando cambian las opciones del cliente.
  function refrescarPagina() {
    if (typeof window.zgOnVipCambio === "function") { try { window.zgOnVipCambio(); } catch (e) {} }
    if (ultimoO && ultimoO.form.dataset.zgbActivo === "1") prepararFormulario(ultimoO);
  }

  function precioCon(o, p) {
    if (o.precio) return o.precio(p || 0);
    return o.total ? o.total() : 0;
  }

  // Cambia el formulario: quita datos de Nequi y captura, pone el cuadro de pago en línea.
  function prepararFormulario(o) {
    ultimoO = o;
    var caja = o.form.querySelector(".zgb-caja");
    if (!caja) {
      caja = document.createElement("div");
      caja.className = "zgb-caja";
      o.submitBtn.parentNode.insertBefore(caja, o.submitBtn);
      var pie = document.createElement("div");
      pie.className = "zgb-pie";
      pie.textContent = "Pago seguro con Wompi (Bancolombia)";
      o.submitBtn.parentNode.insertBefore(pie, o.submitBtn.nextSibling);
      o.submitBtn.addEventListener("click", function () { delete o.form.dataset.zgbDespues; });
    }
    var ahora = info && info.ahora ? info.ahora : 0;
    var cli = info && info.cliente;
    var falta = cli && !Number(cli.is_vip) && cli.vip_meta ? Math.max(0, Number(cli.vip_meta) - Number(cli.servicios || 0)) : 0;
    caja.innerHTML = (ahora ? '<div class="zgb-desc">💡 Si pagas de una vez tienes <b>' + ahora + " % de descuento</b>.</div>" : "") +
      '<div class="zgb-caja-t">💳 Pagas en línea, seguro y al instante:</div>' +
      '<div class="zgb-chips"><span>Nequi</span><span>PSE</span><span>Bancolombia</span><span>Bre-B</span><span>Tarjeta</span></div>' +
      '<div class="zgb-caja-n">No tienes que enviar captura: apenas pagues, tu pedido queda confirmado' +
      (o.esim ? " y tu eSIM sale sola." : ".") + "</div>" +
      (falta ? '<div class="zgb-meta">🎯 Te faltan <b>' + falta + (falta === 1 ? " servicio" : " servicios") + "</b> para ser VIP.</div>" : "");

    // Segundo botón: enviar el pedido y pagar después (solo si el Worker lo permite para este cliente)
    var otro = o.form.querySelector(".zgb-despues");
    if (info && info.despues !== null && info.despues !== undefined) {
      if (!otro) {
        otro = document.createElement("button");
        otro.type = "button";
        otro.className = "zgb-despues";
        var pie3 = o.form.querySelector(".zgb-pie");
        o.submitBtn.parentNode.insertBefore(otro, pie3 || o.submitBtn.nextSibling);
        otro.addEventListener("click", function () {
          o.form.dataset.zgbDespues = "1";
          setTimeout(function () { delete o.form.dataset.zgbDespues; }, 20000);
          if (o.form.requestSubmit) o.form.requestSubmit(); else o.form.dispatchEvent(new Event("submit", { cancelable: true }));
        });
      }
      otro.style.display = "";
    } else if (otro) otro.style.display = "none";

    o.ocultar.forEach(function (el) { if (el && el.dataset.zgbDisplay === undefined) { el.dataset.zgbDisplay = el.style.display; el.style.display = "none"; } });
    caja.style.display = "";
    var pie2 = o.form.querySelector(".zgb-pie");
    if (pie2) pie2.style.display = "";
    o.submitBtn.dataset.zgbTexto = o.submitBtn.dataset.zgbTexto || o.submitBtn.textContent;
    o.form.dataset.zgbActivo = "1";
    actualizarBoton(o);
  }
  function restaurarFormulario(o) {
    var caja = o.form.querySelector(".zgb-caja"), pie = o.form.querySelector(".zgb-pie"), otro = o.form.querySelector(".zgb-despues");
    if (caja) caja.style.display = "none";
    if (pie) pie.style.display = "none";
    if (otro) otro.style.display = "none";
    o.ocultar.forEach(function (el) { if (el && el.dataset.zgbDisplay !== undefined) { el.style.display = el.dataset.zgbDisplay; delete el.dataset.zgbDisplay; } });
    if (o.submitBtn.dataset.zgbTexto) o.submitBtn.textContent = o.submitBtn.dataset.zgbTexto;
    o.form.dataset.zgbActivo = "";
    delete o.form.dataset.zgbDespues;
  }
  function actualizarBoton(o) {
    if (o.form.dataset.zgbActivo !== "1") return;
    var t = precioCon(o, info && info.ahora);
    o.submitBtn.textContent = t > 0 ? "🔒 Pagar ahora " + cop(t) : "🔒 Pagar ahora";
    var otro = o.form.querySelector(".zgb-despues");
    if (otro && info && info.despues !== null && info.despues !== undefined) {
      var t2 = precioCon(o, info.despues);
      otro.textContent = t2 > 0 ? "Enviar pedido · " + cop(t2) : "Enviar pedido";
    }
  }
  // true = el pedido se paga con Bold; false = va por el camino de siempre (enviar sin pagar / con captura)
  function activo(form) { return !!form && form.dataset.zgbActivo === "1" && form.dataset.zgbDespues !== "1"; }

  // ---------- Fiesta VIP: ventana de felicitaciones (una sola vez por cuenta y navegador) ----------
  function revisarFiestaVip(cel) {
    if (!info || !info.cliente || Number(info.cliente.is_vip) !== 1) return;
    var clave = "zg_vip_fiesta_" + cel;
    try { if (localStorage.getItem(clave)) return; localStorage.setItem(clave, "1"); } catch (e) { return; }
    fiestaVip();
  }
  function fiestaVip() {
    ponerCss();
    var nombre = info && info.cliente && String(info.cliente.nombre || "").trim().split(" ")[0];
    var desp = info && info.bold && info.despues !== null && info.despues !== undefined;
    var colores = ["#f59e0b", "#c81d4e", "#10b981", "#3b82f6", "#a855f7", "#facc15"];
    var confeti = "";
    for (var i = 0; i < 70; i++) {
      confeti += '<i style="left:' + (Math.random() * 100).toFixed(1) + "%;background:" + colores[i % colores.length] +
        ";animation-delay:" + (Math.random() * 2.5).toFixed(2) + "s;animation-duration:" + (2.6 + Math.random() * 2.2).toFixed(2) +
        "s;transform:rotate(" + Math.round(Math.random() * 360) + "deg)" + (i % 3 === 0 ? ";border-radius:50%" : "") + '"></i>';
    }
    var ov = document.createElement("div");
    ov.className = "zgv-ov";
    ov.innerHTML = '<div class="zgv-confeti">' + confeti + "</div>" +
      '<div class="zgv-card" role="dialog" aria-modal="true">' +
      '<div class="zgv-corona">👑</div>' +
      '<div class="zgv-t">¡Felicitaciones' + (nombre ? ", " + esc(nombre) : "") + "!</div>" +
      '<div class="zgv-s">🎉 Ahora eres cliente <b>VIP</b> de Zona GSM 🎉</div>' +
      '<div class="zgv-lista">' +
      '<div><span>💸</span><div><b>' + ((info && info.ahora) || 7) + ' % de descuento</b> pagando de una vez</div></div>' +
      (desp ? '<div><span>🤝</span><div><b>Pide ahora y paga después</b>' + (info.despues ? ", con " + info.despues + " % de descuento" : "") + "</div></div>" : "") +
      '<div><span>⭐</span><div>Tu <b>insignia VIP</b> en tu cuenta</div></div>' +
      '<div><span>👥</span><div>Acceso al <b>Grupo VIP</b> de WhatsApp</div></div>' +
      "</div>" +
      '<a class="zgv-grupo" href="https://chat.whatsapp.com/INtyay4olag3rKUcxqOeVl" target="_blank" rel="noopener">Unirme al Grupo VIP</a>' +
      '<button type="button" class="zgv-ok">¡Genial!</button></div>';
    document.body.appendChild(ov);
    ov.querySelector(".zgv-ok").addEventListener("click", function () { ov.remove(); });
  }

  // La sincronización de la cuenta vio un cambio de VIP: vuelve a preguntar descuentos y repinta.
  function cuentaCambio() {
    cacheDisp = {};
    var ses = leerSesion();
    if (ses) opciones(ses.celular);
  }

  // Crea el pedido con pago Bold y lleva al cliente a la pantalla de pago.
  function pagar(datos) {
    datos.metodo_pago = "bold";
    datos.volver = location.origin + location.pathname;
    delete datos.comprobanteBase64;
    return fetch(WORKER, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(datos) })
      .then(function (r) { return r.json(); })
      .then(function (d) {
        if (!d || !d.success || !d.pago_url) throw new Error((d && d.error) || "No se pudo abrir el pago");
        try { sessionStorage.setItem("zgb_ultimo", d.numero_orden); } catch (e) {}
        location.href = d.pago_url;
        return d;
      });
  }

  // ---------- Pantalla al volver de Bold ----------
  var CSS = ".zgb-desc{background:#ecfdf5;border:1px solid #a7f3d0;border-radius:10px;padding:8px 10px;font-size:12.5px;color:#065f46;font-weight:700}" +
    ".zgb-meta{background:#fffbeb;border:1px solid #fde68a;border-radius:10px;padding:7px 10px;font-size:12px;color:#92400e;font-weight:700}" +
    ".zgb-despues{width:100%;margin-top:10px;padding:12px;border-radius:12px;border:1.5px solid #cbd5e1;background:#fff;color:#334155;font-size:14px;font-weight:800;cursor:pointer;min-height:46px}" +
    ".zgv-ov{position:fixed;inset:0;background:rgba(15,23,42,.72);display:flex;align-items:center;justify-content:center;padding:18px;z-index:30000;overflow:hidden;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif}" +
    ".zgv-confeti{position:absolute;inset:0;pointer-events:none}.zgv-confeti i{position:absolute;top:-20px;width:9px;height:14px;opacity:.95;animation-name:zgvcae;animation-timing-function:linear;animation-iteration-count:infinite}" +
    "@keyframes zgvcae{0%{transform:translateY(-20px) rotate(0)}100%{transform:translateY(110vh) rotate(720deg)}}" +
    ".zgv-card{position:relative;background:linear-gradient(180deg,#fffbeb,#fff 45%);border:2px solid #fcd34d;border-radius:26px;padding:24px 20px 18px;width:100%;max-width:370px;max-height:92vh;overflow:auto;text-align:center;box-shadow:0 25px 60px rgba(0,0,0,.4);animation:zgventra .55s cubic-bezier(.2,1.4,.4,1)}" +
    "@keyframes zgventra{0%{transform:scale(.5);opacity:0}100%{transform:scale(1);opacity:1}}" +
    ".zgv-corona{font-size:64px;line-height:1;animation:zgvsalta 1.2s ease-in-out infinite}@keyframes zgvsalta{0%,100%{transform:translateY(0) rotate(-6deg)}50%{transform:translateY(-10px) rotate(6deg)}}" +
    ".zgv-t{font-size:23px;font-weight:900;color:#0f172a;margin-top:8px}.zgv-s{font-size:14.5px;color:#92400e;margin-top:6px}" +
    ".zgv-lista{display:flex;flex-direction:column;gap:9px;margin:16px 0 14px;text-align:left}.zgv-lista>div{display:flex;gap:10px;align-items:center;background:#fff;border:1px solid #fde68a;border-radius:12px;padding:9px 11px;font-size:13.5px;color:#334155}" +
    ".zgv-lista span{font-size:22px}.zgv-grupo{display:block;padding:11px;border-radius:12px;background:#075e54;color:#fff;font-weight:800;text-decoration:none;font-size:14px;margin-bottom:8px}" +
    ".zgv-ok{width:100%;padding:13px;border:0;border-radius:12px;background:#c81d4e;color:#fff;font-size:16px;font-weight:900;cursor:pointer}" +
    ".zgb-caja{background:#f8fafc;border:1px solid #e2e8f0;border-radius:12px;padding:10px;margin-bottom:12px;display:flex;flex-direction:column;gap:8px}" +
    ".zgb-caja-t{font-size:12px;font-weight:800;color:#0f172a}.zgb-chips{display:flex;flex-wrap:wrap;gap:6px}" +
    ".zgb-chips span{background:#f1f5f9;border:1px solid #e2e8f0;border-radius:8px;padding:5px 9px;font-size:11.5px;font-weight:800;color:#334155}" +
    ".zgb-hist{margin-top:5px;font-size:11.5px;font-weight:800;color:#b45309;background:#fffbeb;border:1px solid #fde68a;border-radius:8px;padding:5px 8px}" +
    ".zgb-hist a{color:#c81d4e;text-decoration:underline}.zgb-hist-no{color:#b91c1c;background:#fef2f2;border-color:#fecaca}" +
    ".zgb-hist-ok{color:#047857;background:#ecfdf5;border-color:#a7f3d0}" +
    ".zgb-caja-n{font-size:11.5px;color:#475569;line-height:1.4}.zgb-pie{text-align:center;font-size:11px;color:#94a3b8;margin-top:6px}" +
    ".zgb-ov{position:fixed;inset:0;background:rgba(15,23,42,.6);display:flex;align-items:center;justify-content:center;padding:16px;z-index:20000}" +
    ".zgb-card{background:#fff;border-radius:22px;padding:20px 18px;width:100%;max-width:380px;max-height:92vh;overflow:auto;display:flex;flex-direction:column;gap:12px;box-shadow:0 20px 50px rgba(0,0,0,.3);font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif}" +
    ".zgb-c{text-align:center;align-items:center}.zgb-h{font-size:18px;font-weight:900;color:#0f172a}.zgb-p{font-size:13px;color:#475569;line-height:1.5}" +
    ".zgb-nro{background:#f1f5f9;border:1px solid #cbd5e1;border-radius:999px;padding:4px 12px;font-family:monospace;font-size:13px;font-weight:900;color:#0f172a;align-self:center}" +
    ".zgb-spin{width:70px;height:70px;border-radius:50%;border:7px solid #fde7ee;border-top-color:#c81d4e;animation:zgbgira 1s linear infinite;box-sizing:border-box}" +
    "@keyframes zgbgira{to{transform:rotate(360deg)}}" +
    ".zgb-pasos{width:100%;background:#f8fafc;border-radius:12px;padding:11px;display:flex;flex-direction:column;gap:6px;text-align:left;box-sizing:border-box}" +
    ".zgb-pasos div{font-size:12.5px;font-weight:800}.zgb-ok{color:#059669}.zgb-ya{color:#c81d4e}.zgb-no{color:#94a3b8;font-weight:700}" +
    ".zgb-btn{width:100%;padding:12px;border:0;border-radius:12px;background:#c81d4e;color:#fff;font-size:14.5px;font-weight:800;cursor:pointer;min-height:46px;text-decoration:none;display:flex;align-items:center;justify-content:center;box-sizing:border-box}" +
    ".zgb-btn2{background:#fff;color:#334155;border:1px solid #cbd5e1}.zgb-verde{display:flex;align-items:center;gap:10px;background:#ecfdf5;border-radius:14px;padding:10px 12px;text-align:left}" +
    ".zgb-check{width:36px;height:36px;border-radius:50%;background:#059669;color:#fff;display:flex;align-items:center;justify-content:center;font-size:20px;font-weight:900;flex-shrink:0}" +
    ".zgb-qr{width:220px;max-width:100%;align-self:center;border-radius:12px;border:1px solid #e2e8f0;background:#fff}" +
    ".zgb-num{background:#ecfdf5;border:1px solid #a7f3d0;border-radius:12px;padding:9px 11px;display:flex;align-items:center;justify-content:space-between;gap:8px}" +
    ".zgb-num b{font-family:monospace;font-size:14px;color:#065f46;word-break:break-all}.zgb-num button{border:0;border-radius:8px;background:#059669;color:#fff;font-size:11px;font-weight:800;padding:7px 10px;cursor:pointer}";

  function ponerCss() {
    if (document.getElementById("zgb-css")) return;
    var s = document.createElement("style");
    s.id = "zgb-css";
    s.textContent = CSS;
    document.head.appendChild(s);
  }

  function mostrar(html, alCerrar) {
    var ov = document.getElementById("zgb-ov");
    if (!ov) {
      ov = document.createElement("div");
      ov.id = "zgb-ov";
      ov.className = "zgb-ov";
      document.body.appendChild(ov);
    }
    ov.innerHTML = '<div class="zgb-card" role="dialog" aria-modal="true">' + html + "</div>";
    Array.prototype.forEach.call(ov.querySelectorAll("[data-zgb-cerrar]"), function (b) {
      b.addEventListener("click", function () { cerrar(); if (alCerrar) alCerrar(b.getAttribute("data-zgb-cerrar")); });
    });
    return ov;
  }
  function cerrar() { var ov = document.getElementById("zgb-ov"); if (ov) ov.remove(); }

  function pantallaConfirmando(nro, paso) {
    mostrar('<div class="zgb-card zgb-c" style="padding:0;box-shadow:none;gap:14px">' +
      '<div class="zgb-spin"></div><div class="zgb-h">Confirmando tu pago…</div>' +
      '<span class="zgb-nro">' + esc(nro) + "</span>" +
      '<div class="zgb-p">Estamos confirmando que tu pago llegó. Normalmente son unos segundos. No cierres esta página.</div>' +
      '<div class="zgb-pasos"><div class="zgb-ok">✓ Pedido creado</div><div class="zgb-ok">✓ Pago hecho</div>' +
      '<div class="zgb-ya">● Confirmando el pago</div><div class="zgb-no">○ ' + esc(paso) + "</div></div></div>");
  }

  function revisarRetorno(o) {
    ponerCss();
    var params = new URLSearchParams(location.search);
    var nro = (params.get("pago") || "").trim();
    if (!/^[A-Z]+-[A-Z0-9]+$/.test(nro)) return;
    params.delete("pago");
    var tx = (params.get("id") || "").trim().slice(0, 80);
    ["id", "env", "bold-order-id", "bold-tx-status"].forEach(function (k) { params.delete(k); });
    var resto = params.toString();
    try { history.replaceState(null, "", location.pathname + (resto ? "?" + resto : "") + location.hash); } catch (e) {}

    var ses = leerSesion();
    var esEsim = nro.indexOf("ESIM-") === 0;
    var paso = esEsim ? "Entrega de tu eSIM" : "Tu pedido pasa a proceso";
    if (!ses) {
      mostrar('<div class="zgb-h">Pedido ' + esc(nro) + '</div><div class="zgb-p">Tu sesión se cerró. Entra con tu PIN y WhatsApp en <b>' +
        esc(o.textoHistorial || "Mis pedidos") + "</b> para ver si el pago quedó confirmado.</div>" +
        '<button class="zgb-btn" data-zgb-cerrar="historial">Ver mis pedidos</button>',
        function () { if (o.alVerHistorial) o.alVerHistorial(nro); });
      return;
    }
    pantallaConfirmando(nro, paso);
    var inicio = Date.now(), intentos = 0;
    function preguntar() {
      intentos++;
      fetch(WORKER + "?action=bold_estado&pin=" + ses.pin + "&celular=" + ses.celular + "&numero_orden=" + encodeURIComponent(nro) + (tx ? "&id=" + encodeURIComponent(tx) : ""))
        .then(function (r) { return r.json(); })
        .then(function (d) {
          if (!d || !d.success) throw new Error((d && d.error) || "sin respuesta");
          var x = d.orden;
          if (x.bold_estado === "APROBADO" || x.pago === "Pagado") return pantallaAprobado(x, o);
          if (x.bold_estado === "RECHAZADO") return pantallaRechazado(x, o);
          if (x.bold_estado === "REVISAR") return pantallaRevisar(x, o);
          seguir(x);
        })
        .catch(function () { seguir(null); });
    }
    function seguir(x) {
      if (Date.now() - inicio > 180000) return pantallaSinConfirmar(nro, x, o);
      setTimeout(preguntar, intentos < 20 ? 3000 : 6000);
    }
    setTimeout(preguntar, 1500);
  }

  function pantallaAprobado(x, o) {
    if (window.ZGMedir) window.ZGMedir.compra(x);
    var metodo = String(x.bold_metodo || "").replace(/_/g, " ").toLowerCase();
    metodo = metodo ? " · " + metodo.charAt(0).toUpperCase() + metodo.slice(1) : "";
    var html = '<div class="zgb-verde"><div class="zgb-check">✓</div><div><div style="font-size:15px;font-weight:900;color:#065f46">Pago confirmado</div>' +
      '<div style="font-size:11.5px;color:#047857">' + cop(x.precio) + esc(metodo) + " · " + esc(x.numero_orden) + "</div></div></div>";
    var esEsim = x.numero_orden.indexOf("ESIM-") === 0;
    if (esEsim && x.qr_url) {
      html += '<div class="zgb-h" style="text-align:center;font-size:15px">Tu ' + esc(x.operador || "eSIM") + "</div>" +
        '<img class="zgb-qr" alt="Código QR de tu eSIM" src="' + esc(x.qr_url) + '">';
      if (x.numero_esim) html += '<div class="zgb-num"><b>' + esc(x.numero_esim) + '</b><button type="button" data-zgb-copiar>Copiar</button></div>';
      html += '<a class="zgb-btn" href="' + esc(x.qr_url) + '" target="_blank" rel="noopener">⬇ Abrir QR para guardarlo</a>';
    } else if (esEsim) {
      html += '<div class="zgb-p">Tu pago ya está confirmado. Estamos preparando tu eSIM: te aparece en <b>' + esc(o.textoHistorial || "Mis pedidos") + "</b> en unos minutos.</div>";
    } else {
      html += '<div class="zgb-p">Tu pago ya está confirmado y tu pedido pasó a proceso. Te avisamos cuando esté listo; puedes verlo en <b>' +
        esc(o.textoHistorial || "Mis pedidos") + "</b>.</div>";
    }
    html += '<button class="zgb-btn zgb-btn2" data-zgb-cerrar="historial">Ver mis pedidos</button>' +
      '<button class="zgb-btn zgb-btn2" data-zgb-cerrar="listo">Listo</button>';
    var ov = mostrar(html, function (que) { if (que === "historial" && o.alVerHistorial) o.alVerHistorial(x.numero_orden); });
    var cp = ov.querySelector("[data-zgb-copiar]");
    if (cp) cp.addEventListener("click", function () {
      var t = x.numero_esim;
      (navigator.clipboard ? navigator.clipboard.writeText(t) : Promise.reject()).then(function () { cp.textContent = "Copiado"; })
        .catch(function () { window.prompt("Copia el número:", t); });
    });
  }
  function pantallaRechazado(x, o) {
    mostrar('<div class="zgb-h">El pago no se completó</div><span class="zgb-nro">' + esc(x.numero_orden) + "</span>" +
      '<div class="zgb-p">El enlace de pago venció o se canceló y no se cobró nada. Si quieres, haz el pedido otra vez.</div>' +
      '<button class="zgb-btn" data-zgb-cerrar="listo">Entendido</button>');
  }
  function pantallaRevisar(x, o) {
    mostrar('<div class="zgb-h">Estamos revisando tu pago</div><span class="zgb-nro">' + esc(x.numero_orden) + "</span>" +
      '<div class="zgb-p">El valor pagado no coincide con el del pedido. Ya le avisamos a Zona GSM; te escribimos por WhatsApp.</div>' +
      '<button class="zgb-btn" data-zgb-cerrar="listo">Entendido</button>');
  }
  function pantallaSinConfirmar(nro, x, o) {
    var volver = x && x.bold_url ? '<a class="zgb-btn" href="' + esc(x.bold_url) + '">Ir a pagar</a>' : "";
    mostrar('<div class="zgb-h">Aún no vemos tu pago</div><span class="zgb-nro">' + esc(nro) + "</span>" +
      '<div class="zgb-p">Si ya pagaste, puede tardar unos minutos más: revisa en <b>' + esc(o.textoHistorial || "Mis pedidos") +
      "</b>. Si no alcanzaste a pagar, puedes hacerlo ahora.</div>" + volver +
      '<button class="zgb-btn zgb-btn2" data-zgb-cerrar="historial">Ver mis pedidos</button>',
      function (que) { if (que === "historial" && o.alVerHistorial) o.alVerHistorial(nro); });
  }

  // Línea extra para la tarjeta del pedido en el historial del cliente
  function extraHistorial(o) {
    var e = o && o.bold_estado;
    if (e === "PENDIENTE") return '<div class="zgb-hist">⏳ Esperando tu pago en línea' +
      (o.bold_url ? ' · <a href="' + esc(o.bold_url) + '" onclick="event.stopPropagation()">Pagar ahora</a>' : "") + "</div>";
    if (e === "RECHAZADO") return '<div class="zgb-hist zgb-hist-no">El pago en línea no se completó. Haz el pedido de nuevo.</div>';
    if (e === "REVISAR") return '<div class="zgb-hist zgb-hist-no">Estamos revisando tu pago.</div>';
    if (e === "APROBADO") return '<div class="zgb-hist zgb-hist-ok">✓ Pago confirmado</div>';
    return "";
  }

  window.ZGBold = {
    extraHistorial: extraHistorial,
    disponible: disponible, opciones: opciones, pct: pct, descontar: descontar, cuentaCambio: cuentaCambio, fiestaVip: fiestaVip,
    prepararFormulario: prepararFormulario, restaurarFormulario: restaurarFormulario,
    actualizarBoton: actualizarBoton, activo: activo, pagar: pagar, revisarRetorno: revisarRetorno, ponerCss: ponerCss,
  };
  ponerCss();
})();
