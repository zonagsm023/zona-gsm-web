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
  function cop(n) { return "$" + Math.round(Number(String(n).replace(/[^\d]/g, "")) || 0).toLocaleString("es-CO"); }
  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }

  // ¿Este cliente puede pagar con Bold? (en modo pruebas solo los celulares de prueba)
  function disponible(celular) {
    var cel = String(celular || "").replace(/\D/g, "");
    if (cacheDisp[cel] !== undefined) return Promise.resolve(cacheDisp[cel]);
    return fetch(WORKER + "?action=get_pagos_config&celular=" + encodeURIComponent(cel))
      .then(function (r) { return r.json(); })
      .then(function (d) { cacheDisp[cel] = !!(d && d.bold); return cacheDisp[cel]; })
      .catch(function () { return false; });
  }

  // Cambia el formulario: quita datos de Nequi y captura, pone el cuadro de pago en línea.
  function prepararFormulario(o) {
    var caja = o.form.querySelector(".zgb-caja");
    if (!caja) {
      caja = document.createElement("div");
      caja.className = "zgb-caja";
      caja.innerHTML = '<div class="zgb-caja-t">💳 Pagas en línea, seguro y al instante:</div>' +
        '<div class="zgb-chips"><span>Nequi</span><span>PSE</span><span>Bancolombia</span><span>Tarjeta</span></div>' +
        '<div class="zgb-caja-n">No tienes que enviar captura: apenas pagues, tu pedido queda confirmado' +
        (o.esim ? " y tu eSIM sale sola." : ".") + "</div>";
      o.submitBtn.parentNode.insertBefore(caja, o.submitBtn);
      var pie = document.createElement("div");
      pie.className = "zgb-pie";
      pie.textContent = "Pago procesado por Bold";
      o.submitBtn.parentNode.insertBefore(pie, o.submitBtn.nextSibling);
    }
    o.ocultar.forEach(function (el) { if (el) { el.dataset.zgbDisplay = el.style.display; el.style.display = "none"; } });
    caja.style.display = "";
    var pie2 = o.form.querySelector(".zgb-pie");
    if (pie2) pie2.style.display = "";
    o.submitBtn.dataset.zgbTexto = o.submitBtn.dataset.zgbTexto || o.submitBtn.textContent;
    o.form.dataset.zgbActivo = "1";
    actualizarBoton(o);
  }
  function restaurarFormulario(o) {
    var caja = o.form.querySelector(".zgb-caja"), pie = o.form.querySelector(".zgb-pie");
    if (caja) caja.style.display = "none";
    if (pie) pie.style.display = "none";
    o.ocultar.forEach(function (el) { if (el && el.dataset.zgbDisplay !== undefined) { el.style.display = el.dataset.zgbDisplay; delete el.dataset.zgbDisplay; } });
    if (o.submitBtn.dataset.zgbTexto) o.submitBtn.textContent = o.submitBtn.dataset.zgbTexto;
    o.form.dataset.zgbActivo = "";
  }
  function actualizarBoton(o) {
    if (o.form.dataset.zgbActivo !== "1") return;
    var t = o.total ? o.total() : 0;
    o.submitBtn.textContent = t > 0 ? "🔒 Pagar " + cop(t) : "🔒 Pagar";
  }
  function activo(form) { return !!form && form.dataset.zgbActivo === "1"; }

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
  var CSS = ".zgb-caja{background:#f8fafc;border:1px solid #e2e8f0;border-radius:12px;padding:10px;margin-bottom:12px;display:flex;flex-direction:column;gap:8px}" +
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
      '<div class="zgb-p">Bold nos está avisando que tu pago llegó. Normalmente son unos segundos. No cierres esta página.</div>' +
      '<div class="zgb-pasos"><div class="zgb-ok">✓ Pedido creado</div><div class="zgb-ok">✓ Pago hecho en Bold</div>' +
      '<div class="zgb-ya">● Confirmando con Bold</div><div class="zgb-no">○ ' + esc(paso) + "</div></div></div>");
  }

  function revisarRetorno(o) {
    ponerCss();
    var params = new URLSearchParams(location.search);
    var nro = (params.get("pago") || "").trim();
    if (!/^[A-Z]+-[A-Z0-9]+$/.test(nro)) return;
    params.delete("pago");
    ["bold-order-id", "bold-tx-status"].forEach(function (k) { params.delete(k); });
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
      fetch(WORKER + "?action=bold_estado&pin=" + ses.pin + "&celular=" + ses.celular + "&numero_orden=" + encodeURIComponent(nro))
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
    if (e === "APROBADO") return '<div class="zgb-hist zgb-hist-ok">✓ Pago confirmado por Bold</div>';
    return "";
  }

  window.ZGBold = {
    extraHistorial: extraHistorial,
    disponible: disponible, prepararFormulario: prepararFormulario, restaurarFormulario: restaurarFormulario,
    actualizarBoton: actualizarBoton, activo: activo, pagar: pagar, revisarRetorno: revisarRetorno, ponerCss: ponerCss,
  };
  ponerCss();
})();
