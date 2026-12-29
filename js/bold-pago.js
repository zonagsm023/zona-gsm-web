/* Zona GSM — pago en línea con Bold (compartido por eSIM, No Registros y Rentas).
 * El pedido se crea en el Worker, el cliente paga en la pantalla de Bold y al volver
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
  // Acepta "$14.300" y también "14300.0", que es como lo guarda la base.
  function cop(n) { var s = String(n == null ? "" : n).trim(); return "$" + Math.round(/^\d+(\.\d{1,2})?$/.test(s) ? Number(s) : Number(s.replace(/[^\d]/g, "")) || 0).toLocaleString("es-CO"); }
  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }

  // Opciones de pago del cliente de la sesión (las decide el Worker):
  //   bold: paga en línea · ahora: descuento % pagando ya · despues: descuento % enviando sin pagar (null = no puede)
  //   cliente: { nombre, is_vip, servicios, vip_meta }
  var info = null, infoCel = "", ultimoO = null;

  function normalizar(d, conPin) {
    var bold = !!(d && d.bold), llave = !d || d.llave !== false, rec = Number(d && d.bold_recargo) || 0;
    if (!conPin || !d || !("ahora" in d)) return { bold: bold, ahora: bold ? 0 : null, despues: bold ? null : 0, cliente: null, saldo: 0, recargo: rec, ceo: null, llave: llave };
    var n = function (v) { return v === null || v === undefined ? null : Number(v) || 0; };
    return { bold: bold, ahora: n(d.ahora), despues: n(d.despues), cliente: d.cliente || null, saldo: Number(d.saldo) || 0, recargo: rec, ceo: d.ceo || null, llave: llave };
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
  // Membresía CEO: precio del proveedor por servicio (lo manda el Worker solo a ese cliente). 0 = no es CEO.
  function esCeo() { var ses = leerSesion(); return !!(info && info.ceo && ses && ses.celular === infoCel); }
  function ceo(pref, nombre) {
    if (!esCeo()) return 0;
    var k = String(nombre || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toUpperCase().trim();
    return Number((info.ceo[pref] || {})[k]) || 0;
  }
  // Descuento del dueño: precio rebajado por unidad que mandó el Worker (get_precios). 0 = ese servicio no baja.
  var promo = null;
  function ponerPromo(p) { promo = p || null; }
  function rebaja(pref, nombre) {
    if (!promo || esCeo()) return 0;
    return Number((promo[pref] || {})[String(nombre || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toUpperCase().trim()]) || 0;
  }
  // El total que el cliente está viendo según cómo paga: el Worker no cobra más que esto sin avisar.
  function visto(o, enLinea) { return info ? precioCon(o, enLinea ? info.ahora : info.despues) : 0; }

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
    else if (ultimoO) pintarSaldo(ultimoO);
  }

  function precioCon(o, p) {
    if (o.precio) return o.precio(p || 0);
    return o.total ? o.total() : 0;
  }

  // ---------- Saldo a favor en el formulario ----------
  // Si alcanza, el pedido se paga completo con el saldo; si no, se usa lo que haya y solo se paga el resto.
  function pintarSaldo(o) {
    ultimoO = o;
    var f = o.form, act = f.dataset.zgbActivo === "1", ses = leerSesion();
    var s = info && ses && ses.celular === infoCel ? info.saldo || 0 : 0, t = precioCon(o, act ? info.ahora : pct());
    var el = f.querySelector(".zgb-saldo");
    if (!(s > 0 && t > 0)) { if (el) el.remove(); el = null; }
    else if (!el) {
      ponerCss();
      el = document.createElement("label");
      el.className = "zgb-saldo";
      el.innerHTML = '<input type="checkbox" checked><span><b></b><small></small></span>';
      o.submitBtn.parentNode.insertBefore(el, f.querySelector(".zgb-caja") || o.submitBtn);
      el.querySelector("input").addEventListener("change", function () { if (f.dataset.zgbActivo === "1") actualizarBoton(ultimoO); else pintarSaldo(ultimoO); });
    }
    var usa = !!el && el.querySelector("input").checked, todo = usa && s >= t, resto = usa ? t - s : t;
    if (act && usa && !todo && resto < 1000) resto = Math.min(t, 1000); // el pago en línea no recibe menos de $1.000
    f.dataset.zgbConSaldo = usa ? "1" : "";
    f.dataset.zgbTodo = todo ? "1" : "";
    if (el) {
      el.querySelector("b").textContent = "Usar mi saldo a favor (" + cop(s) + ")";
      el.querySelector("small").textContent = !usa ? "Tu saldo queda guardado para otro pedido." : todo ? "Se paga todo con tu saldo y te quedan " + cop(s - t) + "." : "Usas " + cop(t - resto) + " de tu saldo y solo pagas " + cop(resto) + ".";
    }
    var caja = f.querySelector(".zgb-caja"), pie = f.querySelector(".zgb-pie");
    if (act && caja) caja.style.display = todo ? "none" : "";
    if (act && pie) pie.style.display = todo ? "none" : "";
    // Sin pago en línea: si el saldo alcanza no hacen falta los datos de pago ni la captura.
    if (!act) o.ocultar.forEach(function (x) {
      if (!x) return;
      if (todo && x.dataset.zgbSaldoDisplay === undefined) { x.dataset.zgbSaldoDisplay = x.style.display; x.style.display = "none"; }
      else if (!todo && x.dataset.zgbSaldoDisplay !== undefined) { x.style.display = x.dataset.zgbSaldoDisplay; delete x.dataset.zgbSaldoDisplay; }
    });
    if (!act && (todo || f.dataset.zgbTextoSaldo)) {
      f.dataset.zgbTextoSaldo = f.dataset.zgbTextoSaldo || o.submitBtn.textContent;
      o.submitBtn.textContent = todo ? "✓ Pagar con mi saldo " + cop(t) : f.dataset.zgbTextoSaldo;
      if (!todo) delete f.dataset.zgbTextoSaldo;
    }
    return { usa: usa, todo: todo, total: t, resto: resto };
  }
  // true = la página manda el pedido sin pago en línea y quiere usar el saldo para una parte
  function conSaldo(form) { return !!form && form.dataset.zgbActivo !== "1" && form.dataset.zgbConSaldo === "1"; }

  // Cambia el formulario: quita datos de Nequi y captura, pone el cuadro de pago en línea.
  function prepararFormulario(o) {
    ultimoO = o;
    // Lo que el saldo había escondido vuelve a su estado antes de que el pago en línea lo esconda.
    o.ocultar.forEach(function (x) { if (x && x.dataset.zgbSaldoDisplay !== undefined) { x.style.display = x.dataset.zgbSaldoDisplay; delete x.dataset.zgbSaldoDisplay; } });
    if (o.form.dataset.zgbTextoSaldo) { o.submitBtn.textContent = o.form.dataset.zgbTextoSaldo; delete o.form.dataset.zgbTextoSaldo; }
    var caja = o.form.querySelector(".zgb-caja");
    if (!caja) {
      caja = document.createElement("div");
      caja.className = "zgb-caja";
      o.submitBtn.parentNode.insertBefore(caja, o.submitBtn);
      var pie = document.createElement("div");
      pie.className = "zgb-pie";
      pie.textContent = "Pago seguro";
      o.submitBtn.parentNode.insertBefore(pie, o.submitBtn.nextSibling);
      o.submitBtn.addEventListener("click", function () { delete o.form.dataset.zgbDespues; });
    }
    var llave = !info || info.llave !== false;
    var ahora = info && info.ahora ? info.ahora : 0;
    if (ahora && precioCon(o, 0) > 0 && precioCon(o, ahora) >= precioCon(o, 0)) ahora = 0; // el descuento de la página ya es mejor
    var cli = info && info.cliente;
    var falta = cli && !Number(cli.is_vip) && !Number(cli.is_ceo) && cli.vip_meta ? Math.max(0, Number(cli.vip_meta) - Number(cli.servicios || 0)) : 0;
    caja.innerHTML = (ahora ? '<div class="zgb-desc">💡 Si pagas de una vez tienes <b>' + ahora + " % de descuento</b>.</div>" : "") +
      '<div class="zgb-caja-t">💳 ' + (llave ? "Toca «Pagar ahora» y elige cómo:" : "Pagas en línea, seguro y al instante:") + "</div>" +
      '<div class="zgb-chips">' + (llave ? "<span>Llave Bre-B</span>" : "") + '<span>Nequi</span><span>PSE</span><span>Bancolombia</span><span>Tarjeta</span></div>' +
      '<div class="zgb-caja-n">' + (llave ? "<b>Por Bold</b> es automático" + (o.esim ? " y tu eSIM sale sola" : "") + ". <b>Por llave</b> subes el comprobante y lo revisamos."
        : "No tienes que enviar captura: apenas pagues, tu pedido queda confirmado" + (o.esim ? " y tu eSIM sale sola." : ".")) + "</div>" +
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
    pintarSaldo(o);
  }
  function actualizarBoton(o) {
    var s = pintarSaldo(o);
    if (o.form.dataset.zgbActivo !== "1") return;
    var t = precioCon(o, info && info.ahora);
    // Recargo de Bold que pone el dueño: el cliente ve el total que le va a cobrar Bold.
    var rec = info && info.recargo || 0, cobro = rec ? Math.round(s.resto * (1 + rec / 100)) : s.resto;
    o.submitBtn.textContent = s.todo ? "✓ Pagar con mi saldo " + cop(t) : t > 0 ? "🔒 Pagar ahora " + cop(cobro) + (rec ? " (incluye " + String(rec).replace(".", ",") + " % Bold)" : "") : "🔒 Pagar ahora";
    var otro = o.form.querySelector(".zgb-despues");
    if (otro && info && info.despues !== null && info.despues !== undefined) otro.style.display = s.todo ? "none" : "";
    if (otro && info && info.despues !== null && info.despues !== undefined) {
      var t2 = precioCon(o, info.despues);
      otro.textContent = t2 > 0 ? "Enviar pedido · " + cop(t2) : "Enviar pedido";
    }
  }
  // true = el pedido se paga con Bold; false = va por el camino de siempre (enviar sin pagar / con captura)
  function activo(form) { return !!form && (form.dataset.zgbActivo === "1" || form.dataset.zgbTodo === "1") && form.dataset.zgbDespues !== "1"; }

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

  // ---------- Pagar ahora: por llave (con comprobante, lo aprueba el dueño) o por Bold (automático) ----------
  // La llave es la que el dueño tiene encendida en el admin («Formas de pago»). Si no hay o no carga, se sigue directo a Bold.
  function buscarLlave() {
    return fetch(WORKER + "?action=get_metodos", { cache: "no-store" }).then(function (r) { return r.json(); })
      .then(function (d) { return (d && d.success && d.llave !== false && d.metodos || []).filter(function (m) { return m.dato && /llave|bre-?b/i.test(m.nombre); })[0] || null; })
      .catch(function () { return null; });
  }
  // La foto se achica antes de enviarla: las capturas de los celulares pesan mucho.
  function achicar(archivo) {
    return new Promise(function (si, no) {
      var u = URL.createObjectURL(archivo), im = new Image();
      im.onload = function () {
        var e = Math.min(1, 1800 / Math.max(im.width, im.height)), c = document.createElement("canvas");
        c.width = Math.round(im.width * e); c.height = Math.round(im.height * e);
        var x = c.getContext("2d"); x.fillStyle = "#fff"; x.fillRect(0, 0, c.width, c.height); x.drawImage(im, 0, 0, c.width, c.height);
        URL.revokeObjectURL(u); si(c.toDataURL("image/jpeg", 0.85));
      };
      im.onerror = function () { URL.revokeObjectURL(u); no(new Error("Esa foto no se pudo abrir. Elige una captura de pantalla.")); };
      im.src = u;
    });
  }
  function pagar(datos) {
    var o = ultimoO, f = o && o.form;
    if (!f || f.dataset.zgbActivo !== "1" || f.dataset.zgbTodo === "1") return pagarBold(datos);
    return buscarLlave().then(function (m) { return m ? elegirPago(o, datos, m) : pagarBold(datos); });
  }
  function elegirPago(o, datos, m) {
    ponerCss();
    var s = pintarSaldo(o), rec = info && info.recargo || 0;
    var porLlave = s.usa ? Math.max(0, s.total - (info.saldo || 0)) : s.total, porBold = rec ? Math.round(s.resto * (1 + rec / 100)) : s.resto;
    return new Promise(function (si, no) {
      function inicio() {
        var ov = mostrar('<div class="zgb-h">¿Cómo quieres pagar?</div>' +
          '<button type="button" class="zgb-op" data-op="llave"><i>🔑</i><span><b>Pagar por llave · ' + cop(porLlave) + "</b><small>Transfieres y subes el comprobante. Lo revisamos y sale tu pedido.</small></span></button>" +
          '<button type="button" class="zgb-op" data-op="bold"><i>⚡</i><span><b>Pagar por Bold · ' + cop(porBold) + "</b><small>Automático: Nequi, PSE, Bancolombia o tarjeta. Sin enviar comprobante." + (rec ? " Incluye " + String(rec).replace(".", ",") + " % de Bold." : "") + "</small></span></button>" +
          '<button type="button" class="zgb-btn zgb-btn2" data-zgb-cerrar="1">Volver</button>', function () { si(null); });
        ov.querySelector('[data-op="llave"]').addEventListener("click", llave);
        ov.querySelector('[data-op="bold"]').addEventListener("click", function (e) {
          Array.prototype.forEach.call(ov.querySelectorAll("button"), function (b) { b.disabled = true; });
          e.currentTarget.querySelector("small").textContent = "Abriendo el pago…";
          pagarBold(datos).then(si, function (x) { cerrar(); no(x); });
        });
        ov.querySelector('[data-op="llave"]').focus();
      }
      function llave() {
        var foto = "", ov = mostrar('<div class="zgb-h">🔑 Pagar por llave</div>' +
          '<div class="zgb-monto"><small>Transfiere exactamente</small>' + cop(porLlave) + "</div>" +
          '<div class="zgb-num"><b>' + esc(m.dato) + '</b><button type="button" data-copiar>Copiar</button></div>' +
          (m.titular ? '<div class="zgb-p" style="text-align:center">A nombre de <b>' + esc(m.titular) + "</b></div>" : "") +
          (m.qr ? '<img class="zgb-qr" src="' + esc(m.qr) + '" alt="QR para pagar por llave">' : "") +
          '<label class="zgb-subir"><input type="file" accept="image/*"><span>📷 Subir comprobante</span></label>' +
          '<div class="zgb-err" role="alert"></div>' +
          '<button type="button" class="zgb-btn" data-enviar disabled>Enviar pedido</button>' +
          '<button type="button" class="zgb-btn zgb-btn2" data-atras>Volver</button>');
        var q = function (x) { return ov.querySelector(x); }, caja = q(".zgb-subir"), err = q(".zgb-err"), env = q("[data-enviar]");
        q("[data-atras]").addEventListener("click", inicio);
        q("[data-copiar]").addEventListener("click", function (e) {
          var b = e.currentTarget, ya = function () { b.textContent = "✓ Copiada"; };
          if (navigator.clipboard) navigator.clipboard.writeText(m.dato).then(ya, function () {}); else if (window.copyText) { window.copyText(m.dato, m.nombre); ya(); }
        });
        q("input").addEventListener("change", function (e) {
          var a = e.target.files && e.target.files[0]; if (!a) return;
          err.textContent = ""; env.disabled = true; foto = "";
          achicar(a).then(function (d) {
            foto = d; env.disabled = false; caja.classList.add("ok");
            var im = caja.querySelector("img") || caja.insertBefore(document.createElement("img"), caja.firstChild);
            im.src = d; im.alt = "Tu comprobante"; caja.querySelector("span").textContent = "✓ Comprobante listo · cambiar";
          }, function (x) { err.textContent = x.message; });
        });
        env.addEventListener("click", function () {
          if (!foto) return;
          Array.prototype.forEach.call(ov.querySelectorAll("button,input"), function (b) { b.disabled = true; });
          env.textContent = "Enviando…"; err.textContent = "";
          var d = Object.assign({}, datos, { metodo_pago: "llave", comprobanteBase64: foto, usar_saldo: s.usa });
          fetch(WORKER, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(d) })
            .then(function (r) { return r.json(); })
            .then(function (r) {
              if (!r || !r.success) throw new Error((r && r.error) || "No se pudo enviar el pedido.");
              // El formulario se cierra: así nadie envía el mismo pedido dos veces.
              ["closeEsimBox", "closeImeiBox", "closeRentBox"].forEach(function (n) { if (typeof window[n] === "function") window[n](); });
              cacheDisp = {};
              mostrar('<div class="zgb-card zgb-c" style="padding:0;box-shadow:none;gap:14px"><div class="zgb-check">✓</div><div class="zgb-h">Recibimos tu pedido</div>' +
                '<span class="zgb-nro">' + esc(r.numero_orden) + '</span><div class="zgb-p">Vamos a revisar tu comprobante. Apenas lo aprobemos, tu pedido sale y lo ves en tu historial.</div>' +
                '<button type="button" class="zgb-btn" data-zgb-cerrar="1">Listo</button></div>', function () { opciones(datos.celular); });
              si(r);
            })
            .catch(function (x) {
              Array.prototype.forEach.call(ov.querySelectorAll("button,input"), function (b) { b.disabled = false; });
              env.textContent = "Enviar pedido";
              err.textContent = x instanceof TypeError ? "Se cortó la conexión. Mira en tu historial si el pedido quedó antes de enviarlo otra vez." : x.message;
            });
        });
      }
      inicio();
    });
  }

  // Crea el pedido con pago Bold y lleva al cliente a la pantalla de pago.
  function pagarBold(datos) {
    var f = ultimoO && ultimoO.form;
    if (!f || f.dataset.zgbActivo === "1") datos.metodo_pago = "bold";
    if (f && f.dataset.zgbConSaldo === "1") datos.usar_saldo = true;
    datos.volver = location.origin + location.pathname;
    delete datos.comprobanteBase64;
    return fetch(WORKER, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(datos) })
      .then(function (r) { return r.json(); })
      .then(function (d) {
        // Pagado completo con el saldo: misma pantalla que al volver del pago
        if (d && d.success && d.pagado_saldo) { location.href = location.pathname + "?pago=" + encodeURIComponent(d.numero_orden); return d; }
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
    ".zgb-saldo{display:flex;gap:10px;align-items:flex-start;background:#ecfdf5;border:1.5px solid #6ee7b7;border-radius:12px;padding:11px 12px;margin:12px 0;cursor:pointer;text-align:left}" +
    ".zgb-saldo input{width:20px;height:20px;margin:0;flex:none;accent-color:#047857}.zgb-saldo b{display:block;font-size:13.5px;color:#065f46}.zgb-saldo small{display:block;font-size:12px;color:#334155;margin-top:2px;line-height:1.4}" +
    ".zgs-pil{display:none;margin:0 auto 18px;padding:10px 16px;border-radius:999px;border:1.5px solid #6ee7b7;background:#ecfdf5;color:#065f46;font-family:inherit;font-weight:800;font-size:13.5px;cursor:pointer;min-height:44px;width:fit-content}.zgs-pil.show{display:block}" +
    ".zgs-n{font-size:34px;font-weight:900;color:#047857;line-height:1.1}.zgs-l{display:flex;flex-direction:column;border-top:1px solid #e2e8f0}.zgs-l>div{display:flex;gap:10px;justify-content:space-between;padding:10px 0;border-bottom:1px solid #e2e8f0;font-size:13px;color:#0f172a}" +
    ".zgs-l small{display:block;color:#64748b;font-size:11.5px;margin-top:2px}.zgs-l b{white-space:nowrap}.zgs-mas{color:#047857}.zgs-caja{background:#fffbeb;border:1px solid #fde68a;border-radius:12px;padding:11px 12px;font-size:13px;color:#78350f;line-height:1.45}.zgs-caja button,.zgb-hist button{border:0;background:none;color:#b91c1c;font-family:inherit;font-weight:800;font-size:12.5px;text-decoration:underline;cursor:pointer;padding:8px 0 0}.zgb-hist button{padding:0;color:#065f46}" +
    ".zgs-f{display:flex;flex-direction:column;gap:10px}.zgs-f label{font-size:12.5px;font-weight:700;color:#334155;display:flex;flex-direction:column;gap:5px}.zgs-f :is(input,select){font-family:inherit;font-weight:500;font-size:16px;padding:11px 12px;border:1px solid #94a3b8;border-radius:10px;background:#fff;color:#0f172a;width:100%;box-sizing:border-box}.zgs-e{color:#b91c1c;font-size:13px;font-weight:700}.zgs-e:empty{display:none}" +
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
    ".zgb-num b{font-family:monospace;font-size:14px;color:#065f46;word-break:break-all}.zgb-num button{border:0;border-radius:8px;background:#059669;color:#fff;font-size:11px;font-weight:800;padding:7px 10px;cursor:pointer}" +
    // Barra verde con un brillo blanco que la recorre mientras se genera el pedido
    ".zgb-barra{position:relative;height:14px;border-radius:999px;background:#bbf7d0;overflow:hidden}" +
    ".zgb-barra i{position:absolute;top:0;bottom:0;left:0;border-radius:999px;background:linear-gradient(90deg,#059669,#10b981);transition:width .8s ease;overflow:hidden}" +
    ".zgb-barra i::after{content:'';position:absolute;top:0;bottom:0;width:45%;left:-45%;background:linear-gradient(90deg,transparent,rgba(255,255,255,.85),transparent);animation:zgbBrillo 1.4s ease-in-out infinite}" +
    "@keyframes zgbBrillo{to{left:110%}}" +
    ".zgb-pct{display:flex;justify-content:space-between;font-size:11.5px;font-weight:800;color:#047857;margin-top:-6px}" +
    ".zgb-cred{background:#0f172a;color:#e2e8f0;border-radius:12px;padding:11px;font-family:monospace;font-size:13px;line-height:1.6;white-space:pre-wrap;word-break:break-all;text-align:left}" +
    ".zgb-ya::before{content:'';display:inline-block;width:8px;height:8px;border-radius:50%;background:#c81d4e;margin-right:6px;animation:zgbLate 1s infinite}" +
    ".zgb-op{width:100%;display:flex;align-items:center;gap:12px;text-align:left;padding:14px;border:1.5px solid #cbd5e1;border-radius:16px;background:#fff;font-family:inherit;cursor:pointer;min-height:64px}.zgb-op:hover,.zgb-op:focus-visible{border-color:#c81d4e;background:#fff7f9}" +
    ".zgb-op i{font-style:normal;font-size:26px;flex:none}.zgb-op span{flex:1}.zgb-op b{display:block;font-size:15.5px;color:#0f172a}.zgb-op small{display:block;font-size:12.5px;color:#475569;line-height:1.4;margin-top:2px}" +
    ".zgb-monto{text-align:center;font-size:28px;font-weight:900;color:#0f172a}.zgb-monto small{display:block;font-size:12.5px;font-weight:700;color:#475569}" +
    ".zgb-subir{display:flex;flex-direction:column;align-items:center;gap:8px;border:2px dashed #94a3b8;border-radius:14px;padding:14px;cursor:pointer;font-size:14px;font-weight:800;color:#334155;text-align:center}.zgb-subir.ok{border-color:#059669;border-style:solid;color:#047857;background:#ecfdf5}.zgb-subir img{max-width:100%;max-height:150px;border-radius:8px}.zgb-subir input{position:absolute;opacity:0;width:1px;height:1px}" +
    ".zgb-err{color:#b91c1c;font-size:13px;font-weight:700;text-align:center}.zgb-err:empty{display:none}.zgb-btn:disabled{opacity:.5;cursor:default}" +
    "@keyframes zgbLate{50%{opacity:.25}}";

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
      '<div class="zgb-ya">Confirmando el pago</div><div class="zgb-no">○ ' + esc(paso) + "</div></div></div>");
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
          if (x.bold_estado === "APROBADO" || x.pago === "Pagado") return pantallaAprobado(x, o, ses);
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

  function listo(x) {
    var p = x.numero_orden.split("-")[0];
    if (p === "ESIM") return !!x.qr_url;
    if (p === "RENT") return !!x.credenciales;
    return /^(exitoso|completado|entregado)$/i.test(x.estado || "");
  }
  function cabecera(x, titulo) {
    var metodo = String(x.bold_metodo || "").replace(/_/g, " ").toLowerCase();
    metodo = metodo ? " · " + metodo.charAt(0).toUpperCase() + metodo.slice(1) : "";
    return '<div class="zgb-verde"><div class="zgb-check">✓</div><div><div style="font-size:15px;font-weight:900;color:#065f46">' + esc(titulo) + "</div>" +
      '<div style="font-size:11.5px;color:#047857">' + cop(x.precio) + esc(metodo) + " · " + esc(x.numero_orden) + "</div></div></div>";
  }
  function barra(v) { return '<div class="zgb-barra"><i style="width:' + v + '%"></i></div>'; }
  var botonesFin = '<button class="zgb-btn zgb-btn2" data-zgb-cerrar="historial">Ver mis pedidos</button>' +
    '<button class="zgb-btn zgb-btn2" data-zgb-cerrar="listo">Listo</button>';

  // Pedido entregado: QR y número (eSIM), usuario y clave (renta) o registro listo.
  function pantallaEntregado(x, o) {
    var p = x.numero_orden.split("-")[0], html;
    if (p === "ESIM") {
      html = cabecera(x, "¡Tu eSIM está lista!") + barra(100) +
        '<div class="zgb-h" style="text-align:center;font-size:15px">Tu ' + esc(x.operador || "eSIM") + "</div>" +
        '<img class="zgb-qr" alt="Código QR de tu eSIM" src="' + esc(x.qr_url) + '">' +
        (x.numero_esim ? '<div class="zgb-num"><b>' + esc(x.numero_esim) + '</b><button type="button" data-zgb-copiar="' + esc(x.numero_esim) + '">Copiar</button></div>' : "") +
        '<a class="zgb-btn" href="' + esc(x.qr_url) + '" target="_blank" rel="noopener">⬇ Guardar QR</a>';
    } else if (p === "RENT") {
      html = cabecera(x, "¡Tu " + (x.tool || "renta") + " está activa!") + barra(100) +
        '<div class="zgb-cred">' + esc(x.credenciales) + "</div>" +
        '<button type="button" class="zgb-btn" data-zgb-copiar="' + esc(x.credenciales) + '">Copiar usuario y clave</button>';
    } else {
      html = cabecera(x, "¡Tu registro está listo!") + barra(100) +
        '<div class="zgb-p">El operador ya registró tu IMEI. Reinicia el celular y listo.</div>';
    }
    var ov = mostrar(html + botonesFin, function (que) { if (que === "historial" && o.alVerHistorial) o.alVerHistorial(x.numero_orden); });
    Array.prototype.forEach.call(ov.querySelectorAll("[data-zgb-copiar]"), function (b) {
      b.addEventListener("click", function () {
        var t = b.getAttribute("data-zgb-copiar"), antes = b.textContent;
        (navigator.clipboard ? navigator.clipboard.writeText(t) : Promise.reject()).then(function () { b.textContent = "Copiado"; setTimeout(function () { b.textContent = antes; }, 1500); })
          .catch(function () { window.prompt("Copia:", t); });
      });
    });
  }

  // Pago confirmado y el pedido generándose: barra verde que avanza sola y se pregunta cada pocos segundos.
  function pantallaAprobado(x, o, ses) {
    if (window.ZGMedir) window.ZGMedir.compra(x);
    if (listo(x)) return pantallaEntregado(x, o);
    var p = x.numero_orden.split("-")[0], reg = p === "ORD", inicio = Date.now(), tardo = false;
    var titulo = p === "ESIM" ? "Generando tu " + (x.operador || "eSIM") + "…" : p === "RENT" ? "Activando tu " + (x.tool || "renta") + "…" : "Registrando tu IMEI" + (x.operador ? " en " + x.operador : "") + "…";
    var haciendo = p === "ESIM" ? "Generando tu eSIM" : p === "RENT" ? "Creando tu acceso" : "El operador está registrando el IMEI";
    var final = p === "ESIM" ? "Te mostramos el QR y el número" : p === "RENT" ? "Te mostramos usuario y clave" : "Registro listo";
    var texto = reg ? "El registro puede tardar <b>desde minutos hasta 24 horas</b>, según el operador. Puedes cerrar esta página: te avisamos cuando esté y lo ves en <b>" + esc(o.textoHistorial || "Mis pedidos") + "</b>."
      : "Normalmente tarda <b>1 a 5 minutos</b>. No cierres esta página: " + (p === "ESIM" ? "el QR" : "tu usuario y clave") + " aparece" + (p === "ESIM" ? "" : "n") + " aquí solo.";
    var ov = mostrar(cabecera(x, "Pago confirmado") + '<div class="zgb-h" data-zgb-tit>' + esc(titulo) + "</div>" + barra(8) +
      '<div class="zgb-pct"><span data-zgb-que>Pedido enviado</span><span data-zgb-pct>8 %</span></div>' +
      '<div class="zgb-pasos"><div class="zgb-ok">✓ Pago confirmado</div><div class="zgb-ok">✓ Pedido enviado</div><div class="zgb-ya">' + esc(haciendo) + '</div><div class="zgb-no">○ ' + esc(final) + "</div></div>" +
      '<div class="zgb-p" data-zgb-txt>' + texto + "</div>" + (reg ? '<button class="zgb-btn zgb-btn2" data-zgb-cerrar="historial">Ver mis pedidos</button>' : ""),
      function (que) { parar = true; if (que === "historial" && o.alVerHistorial) o.alVerHistorial(x.numero_orden); });
    var parar = false, barraEl = ov.querySelector(".zgb-barra i"), pctEl = ov.querySelector("[data-zgb-pct]"), queEl = ov.querySelector("[data-zgb-que]");
    // La barra se acerca a 95 % sin llegar: a los 2 minutos va por la mitad (registros: más lento).
    var paso = setInterval(function () {
      if (parar || !document.getElementById("zgb-ov")) { clearInterval(paso); return; }
      var seg = (Date.now() - inicio) / 1000, v = Math.round(8 + 87 * (1 - Math.exp(-seg / (reg ? 900 : 170))));
      barraEl.style.width = v + "%";
      pctEl.textContent = reg ? "En proceso" : v + " %";
      queEl.textContent = p === "ESIM" ? (v < 30 ? "Pidiendo tu eSIM" : v < 70 ? "Preparando el QR" : "Casi lista") : p === "RENT" ? (v < 40 ? "Pidiendo el usuario y la clave" : "Casi lista") : "Enviado al operador";
      if (!reg && !tardo && seg > 600) {
        tardo = true;
        ov.querySelector("[data-zgb-txt]").innerHTML = "Está tardando más de lo normal. Ya le avisamos a Zona GSM: te llega a <b>" + esc(o.textoHistorial || "Mis pedidos") + "</b> y por WhatsApp. Puedes cerrar esta página.";
        ov.querySelector(".zgb-card").insertAdjacentHTML("beforeend", '<button class="zgb-btn zgb-btn2" data-zgb-cerrar2>Ver mis pedidos</button>');
        ov.querySelector("[data-zgb-cerrar2]").addEventListener("click", function () { parar = true; cerrar(); if (o.alVerHistorial) o.alVerHistorial(x.numero_orden); });
      }
    }, 1000);
    function preguntar() {
      if (parar || !document.getElementById("zgb-ov") || !ses) return;
      fetch(WORKER + "?action=bold_estado&pin=" + ses.pin + "&celular=" + ses.celular + "&numero_orden=" + encodeURIComponent(x.numero_orden))
        .then(function (r) { return r.json(); })
        .then(function (d) {
          if (parar) return;
          var y = d && d.success && d.orden;
          if (y && listo(y)) { parar = true; barraEl.style.width = "100%"; setTimeout(function () { pantallaEntregado(y, o); }, 700); return; }
          if (y && /^(rechazado|cancelado)$/i.test(y.estado || "")) { parar = true; return pantallaRevisar(y, o, true); }
          setTimeout(preguntar, reg ? 20000 : 5000);
        })
        .catch(function () { setTimeout(preguntar, 8000); });
    }
    setTimeout(preguntar, reg ? 10000 : 4000);
  }
  function pantallaRechazado(x, o) {
    mostrar('<div class="zgb-h">El pago no se completó</div><span class="zgb-nro">' + esc(x.numero_orden) + "</span>" +
      '<div class="zgb-p">El enlace de pago venció o se canceló y no se cobró nada. Si quieres, haz el pedido otra vez.</div>' +
      '<button class="zgb-btn" data-zgb-cerrar="listo">Entendido</button>');
  }
  function pantallaRevisar(x, o, pedido) {
    mostrar('<div class="zgb-h">' + (pedido && x.saldo_abonado > 0 ? "Tu pedido fue rechazado" : pedido ? "Tu pedido necesita revisión" : "Estamos revisando tu pago") + '</div><span class="zgb-nro">' + esc(x.numero_orden) + "</span>" +
      '<div class="zgb-p">' + (pedido && x.saldo_abonado > 0 ? (x.motivo_rechazo ? "<b>Motivo:</b> " + esc(x.motivo_rechazo) + "<br>" : "No se pudo hacer este pedido. ") + "Tus <b>" + cop(x.saldo_abonado) + "</b> quedaron en tu <b>saldo a favor</b>: úsalos en otro pedido o pide que te los devolvamos." : pedido ? "Hubo un problema al generar tu pedido. Ya le avisamos a Zona GSM y te escribimos por WhatsApp para entregarlo o devolverte el dinero." : "El valor pagado no coincide con el del pedido. Ya le avisamos a Zona GSM; te escribimos por WhatsApp.") + '</div>' +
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
    if (!o) return "";
    var uso = Number(o.saldo_usado) || 0, ab = Number(o.saldo_abonado) || 0;
    var no = o.motivo_rechazo ? '<div class="zgb-hist zgb-hist-no"><b>Motivo del rechazo:</b> ' + esc(o.motivo_rechazo) + "</div>" : "";
    if (ab > 0) return no + '<div class="zgb-hist zgb-hist-ok">💰 ' + cop(ab) + ' quedaron en tu saldo a favor · <button type="button" onclick="event.stopPropagation();ZGBold.verSaldo()">Ver mi saldo</button></div>';
    return no + lineaPago(o) + (uso > 0 ? '<div class="zgb-hist zgb-hist-ok">💰 Pagaste ' + cop(uso) + " con tu saldo a favor</div>" : "");
  }
  function lineaPago(o) {
    var e = o.bold_estado;
    if (e === "RECHAZADO" && o.estado === "Cancelado") return '<div class="zgb-hist">Pedido cancelado. No se cobró nada.</div>';
    if (e === "PENDIENTE") return '<div class="zgb-hist">⏳ Esperando tu pago en línea' +
      (o.bold_url ? ' · <a href="' + esc(o.bold_url) + '" onclick="event.stopPropagation()">Pagar ahora</a>' : "") + ' · <button type="button" onclick="event.stopPropagation();ZGBold.cancelarPedido(\'' + esc(o.numero_orden) + "')\">Cancelar pedido</button></div>";
    if (e === "RECHAZADO") return '<div class="zgb-hist zgb-hist-no">El pago en línea no se completó. Haz el pedido de nuevo.</div>';
    if (e === "REVISAR") return '<div class="zgb-hist zgb-hist-no">Estamos revisando tu pago.</div>';
    if (e === "APROBADO") return '<div class="zgb-hist zgb-hist-ok">✓ Pago confirmado</div>';
    return "";
  }

  // ---------- Mi saldo: cuánto tiene, movimientos y pedir la devolución ----------
  var sal = null, salCel = "", salVisto = 0;
  var QUE = { ABONO: "Pedido rechazado", USO: "Pago de un pedido", DEVOLUCION: "Devolución de dinero", AJUSTE: "Ajuste de Zona GSM" };
  function fecha(t) { return new Date(t).toLocaleString("es-CO", { timeZone: "America/Bogota", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }); }
  function traerSaldo() {
    var ses = leerSesion();
    if (!ses) { sal = null; salCel = ""; pintarPildora(); return Promise.resolve(null); }
    salCel = ses.celular; salVisto = Date.now();
    return fetch(WORKER + "?action=get_saldo&pin=" + ses.pin + "&celular=" + ses.celular).then(function (r) { return r.json(); }).then(function (d) {
      if (d && d.success && salCel === ses.celular) { sal = d; pintarPildora(); }
      return sal;
    }).catch(function () { return sal; });
  }
  function pintarPildora() {
    var b = document.getElementById("zgs-pil"), barra = document.querySelector(".zg-session-bar"), hay = !!sal; // con la sesión abierta siempre se ve, aunque sea $0
    if (!b) {
      if (!hay || !barra) return;
      b = document.createElement("button");
      b.type = "button"; b.id = "zgs-pil"; b.className = "zgs-pil";
      b.addEventListener("click", verSaldo);
      barra.parentNode.insertBefore(b, barra.nextSibling);
    }
    b.classList.toggle("show", !!hay);
    if (hay) b.textContent = "💰 Mi saldo a favor: " + cop(sal.saldo);
  }
  function enviarSaldo(cuerpo) {
    var ses = leerSesion();
    if (!ses) return Promise.reject(new Error("Tu sesión se cerró. Entra otra vez."));
    cuerpo.pin = ses.pin; cuerpo.celular = ses.celular;
    return fetch(WORKER, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(cuerpo) }).then(function (r) { return r.json(); }).then(function (d) {
      if (!d || !d.success) throw new Error((d && d.error) || "No se pudo guardar. Intenta de nuevo.");
      sal = d; pintarPildora(); cuentaCambio(); pintarVentana();
    });
  }
  function verSaldo() { ponerCss(); if (sal) pintarVentana(); traerSaldo().then(function (d) { if (d) pintarVentana(); }); }
  function pintarVentana() {
    var pend = sal.devoluciones.filter(function (x) { return x.estado === "PENDIENTE"; })[0];
    var dev = {}; sal.devoluciones.forEach(function (x) { dev[x.id] = x; });
    var lista = sal.movimientos.map(function (m) {
      var d = dev[m.ref], que = m.tipo === "DEVOLUCION" ? (m.monto > 0 ? "Devolución cancelada" : d && d.estado === "PAGADA" ? "Dinero devuelto ✓" : "Devolución pedida") : m.tipo === "USO" && m.monto > 0 ? "Volvió a tu saldo" : m.tipo === "ABONO" && m.monto < 0 ? "Pedido reactivado" : QUE[m.tipo];
      var det = (m.tipo === "AJUSTE" ? m.nota : m.tipo === "DEVOLUCION" ? (d && d.medio ? d.medio + " " + d.cuenta : "") : m.ref);
      return "<div><span>" + esc(que) + "<small>" + esc([det, fecha(m.creado)].filter(Boolean).join(" · ")) + (d && d.comprobante_url && m.monto < 0 ? ' · <a href="' + esc(d.comprobante_url) + '" target="_blank" rel="noopener">Comprobante</a>' : "") + '</small></span><b class="' + (m.monto > 0 ? "zgs-mas" : "") + '">' + (m.monto > 0 ? "+" : "−") + cop(Math.abs(m.monto)) + "</b></div>";
    }).join("");
    var ov = mostrar('<div class="zgb-h">Mi saldo a favor</div><div class="zgs-n">' + cop(sal.saldo) + "</div>" +
      '<div class="zgb-p">' + (sal.saldo > 0 ? "Úsalo en cualquier pedido: al pagar te sale la opción. Si no alcanza, solo pagas lo que falta." : "Aquí queda tu dinero cuando nos lo envías por adelantado o si un pedido pagado se rechaza.") + "</div>" +
      sal.apartado.map(function (a) { return '<div class="zgs-caja"><b>' + cop(a.monto) + "</b> están apartados en el pedido " + esc(a.numero_orden) + ", que falta terminar de pagar." + (a.bold_url ? ' <a href="' + esc(a.bold_url) + '">Pagar ahora</a>' : "") + '<br><button type="button" data-liberar="' + esc(a.numero_orden) + '">Cancelar ese pedido y recuperar mi saldo</button></div>'; }).join("") +
      (pend ? '<div class="zgs-caja">⏳ Pediste que te devolvamos <b>' + cop(pend.monto) + "</b> a " + esc(pend.medio + " " + pend.cuenta) + '. Te lo enviamos a esa cuenta.<br><button type="button" data-cancelar="' + esc(pend.id) + '">Cancelar y dejarlo en mi saldo</button></div>' : "") +
      (sal.saldo > 0 && !pend ? '<button type="button" class="zgb-btn zgb-btn2" data-pedir>Quiero que me lo devuelvan</button>' : "") +
      '<div class="zgs-e" role="alert"></div>' + (lista ? '<div class="zgs-l">' + lista + "</div>" : "") + '<button type="button" class="zgb-btn" data-zgb-cerrar="listo">Listo</button>');
    var err = ov.querySelector(".zgs-e");
    function accion(sel, cuerpo) { Array.prototype.forEach.call(ov.querySelectorAll(sel), function (b) { b.addEventListener("click", function () { b.disabled = true; enviarSaldo(cuerpo(b)).catch(function (e) { b.disabled = false; err.textContent = e.message; }); }); }); }
    accion("[data-liberar]", function (b) { return { action: "liberar_saldo", numero_orden: b.getAttribute("data-liberar") }; });
    accion("[data-cancelar]", function (b) { return { action: "cancelar_devolucion", id: b.getAttribute("data-cancelar") }; });
    var p = ov.querySelector("[data-pedir]"); if (p) p.addEventListener("click", pedirDevolucion);
  }
  // El cliente cancela un pedido que no terminó de pagar. La página se vuelve a cargar para que el historial quede al día.
  function cancelarPedido(nro) {
    var ov = mostrar('<div class="zgb-h">¿Cancelar este pedido?</div><span class="zgb-nro">' + esc(nro) + '</span><div class="zgb-p">Todavía no se ha pagado, así que no se cobra nada. Si usaste saldo a favor, vuelve a tu saldo.</div>' +
      '<div class="zgs-e" role="alert"></div><button type="button" class="zgb-btn" data-si>Sí, cancelar</button><button type="button" class="zgb-btn zgb-btn2" data-zgb-cerrar="listo">No, dejarlo</button>');
    var b = ov.querySelector("[data-si]"), err = ov.querySelector(".zgs-e"), ses = leerSesion();
    b.addEventListener("click", function () {
      if (!ses) { err.textContent = "Tu sesión se cerró. Entra otra vez."; return; }
      b.disabled = true; err.textContent = "";
      fetch(WORKER, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "cancelar_pedido", pin: ses.pin, celular: ses.celular, numero_orden: nro }) }).then(function (r) { return r.json(); }).then(function (d) {
        if (!d || !d.success) throw new Error((d && d.error) || "No se pudo cancelar. Intenta de nuevo.");
        mostrar('<div class="zgb-h">Pedido cancelado</div><span class="zgb-nro">' + esc(nro) + '</span><div class="zgb-p">No se cobró nada.</div><button type="button" class="zgb-btn" data-ok>Entendido</button>').querySelector("[data-ok]").addEventListener("click", function () { location.reload(); });
      }).catch(function (e) { b.disabled = false; err.textContent = e.message === "Failed to fetch" ? "Sin conexión. Intenta de nuevo." : e.message; });
    });
  }
  function pedirDevolucion() {
    var idem = window.crypto && crypto.randomUUID ? crypto.randomUUID() : "";
    var ov = mostrar('<div class="zgb-h">Pedir devolución</div><div class="zgb-p">Tienes ' + cop(sal.saldo) + ". Escribe a dónde te lo enviamos. Lo revisa una persona de Zona GSM.</div>" +
      '<form class="zgs-f"><label>¿Cuánto?<input name="monto" inputmode="numeric" required value="' + cop(sal.saldo) + '"></label>' +
      "<label>¿A dónde?<select name=\"medio\">" + sal.medios.map(function (m) { return "<option>" + esc(m) + "</option>"; }).join("") + "</select></label>" +
      '<label>Número de cuenta, celular o llave<input name="cuenta" required minlength="5" maxlength="60" autocomplete="off"></label><label>A nombre de<input name="titular" required minlength="3" maxlength="80" autocomplete="name"></label>' +
      '<div class="zgs-e" role="alert"></div><button class="zgb-btn">Pedir devolución</button><button type="button" class="zgb-btn zgb-btn2" data-volver>Volver</button></form>');
    var f = ov.querySelector("form"), b = f.querySelector(".zgb-btn"), err = f.querySelector(".zgs-e");
    f.querySelector("[data-volver]").addEventListener("click", pintarVentana);
    f.addEventListener("submit", function (e) {
      e.preventDefault();
      b.disabled = true; err.textContent = "";
      enviarSaldo({ action: "pedir_devolucion", monto: Number(f.monto.value.replace(/\D/g, "")), medio: f.medio.value, cuenta: f.cuenta.value.trim(), titular: f.titular.value.trim(), idem: idem }).catch(function (x) { b.disabled = false; err.textContent = x.message; });
    });
  }
  function vigilarSaldo() {
    var ses = leerSesion(), cel = ses ? ses.celular : "";
    if (cel !== salCel || (cel && !document.hidden && Date.now() - salVisto > 60000)) traerSaldo();
    else if (sal && !document.getElementById("zgs-pil")) pintarPildora();
  }

  window.ZGBold = {
    cop: cop, conSaldo: conSaldo, verSaldo: verSaldo, cancelarPedido: cancelarPedido,
    extraHistorial: extraHistorial,
    disponible: disponible, opciones: opciones, pct: pct, descontar: descontar, ceo: ceo, esCeo: esCeo, ponerPromo: ponerPromo, rebaja: rebaja, visto: visto, cuentaCambio: cuentaCambio, fiestaVip: fiestaVip,
    prepararFormulario: prepararFormulario, restaurarFormulario: restaurarFormulario,
    actualizarBoton: actualizarBoton, activo: activo, pagar: pagar, revisarRetorno: revisarRetorno, ponerCss: ponerCss,
  };
  ponerCss();
  // Con la sesión abierta pregunta de una vez el nivel del cliente (así los precios CEO salen sin abrir un pedido).
  setTimeout(function () { var s = leerSesion(); if (s) opciones(s.celular); }, 300);
  setTimeout(vigilarSaldo, 600);
  setInterval(vigilarSaldo, 3000);
})();
