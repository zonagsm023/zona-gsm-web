/* Zona GSM — Medición de publicidad (window.ZGMedir)
 *
 * 1) Fuente: recuerda de qué anuncio o link llegó la persona (30 días, en todas las páginas de zonagsm.site).
 *    Se lee del link: ?ref=fb-imei  ·  ?fuente=...  ·  ?utm_source=facebook&utm_campaign=imei  ·  fbclid → "fb"
 *    Se manda sola al Worker al crear la cuenta (PIN) y al hacer cada pedido.
 * 2) Píxel de Meta: si PIXEL_ID tiene el número, avisa a Facebook/Instagram:
 *    PageView (abre la página) · CompleteRegistration (crea su PIN) · InitiateCheckout (va a pagar con Bold)
 *    Lead (envía pedido para pagar después) · Purchase (Bold confirmó el pago)
 */
(function () {
  "use strict";
  var PIXEL_ID = "1696193255205505"; // ← número del píxel de Meta (Administrador de eventos). Vacío = sin píxel.

  var DIAS = 30;
  var dominio = /(^|\.)zonagsm\.site$/.test(location.hostname) ? "; domain=.zonagsm.site" : "";

  function limpiar(v) { return String(v || "").toLowerCase().replace(/[^a-z0-9_-]/g, "").slice(0, 40); }

  function leerCookie() {
    var m = document.cookie.match(/(?:^|;\s*)zg_fuente=([^;]*)/);
    return m ? limpiar(decodeURIComponent(m[1])) : "";
  }

  // Fuente que trae el link actual (si trae una, reemplaza a la anterior: cuenta el último anuncio)
  (function capturar() {
    var q;
    try { q = new URLSearchParams(location.search); } catch (e) { return; }
    var f = q.get("ref") || q.get("fuente");
    if (!f && q.get("utm_source")) f = q.get("utm_source") + (q.get("utm_campaign") ? "-" + q.get("utm_campaign") : "");
    if (!f && q.get("fbclid")) f = "fb";
    if (!f && q.get("gclid")) f = "google";
    f = limpiar(f);
    if (f) document.cookie = "zg_fuente=" + encodeURIComponent(f) + "; max-age=" + DIAS * 86400 + "; path=/" + dominio + "; SameSite=Lax";
  })();

  function fuente() { return leerCookie(); }

  // ---------- Píxel de Meta ----------
  if (PIXEL_ID) {
    /* Código estándar del píxel de Meta */
    !function (f, b, e, v, n, t, s) {
      if (f.fbq) return; n = f.fbq = function () { n.callMethod ? n.callMethod.apply(n, arguments) : n.queue.push(arguments); };
      if (!f._fbq) f._fbq = n; n.push = n; n.loaded = !0; n.version = "2.0"; n.queue = [];
      t = b.createElement(e); t.async = !0; t.src = v; s = b.getElementsByTagName(e)[0]; s.parentNode.insertBefore(t, s);
    }(window, document, "script", "https://connect.facebook.net/en_US/fbevents.js");
    window.fbq("init", PIXEL_ID);
    window.fbq("track", "PageView");
  }

  function evento(nombre, datos, id) {
    if (!PIXEL_ID || typeof window.fbq !== "function") return;
    try { window.fbq("track", nombre, datos || {}, id ? { eventID: id } : undefined); } catch (e) {}
  }

  function pesos(v) {
    if (typeof v === "number") return v;
    var n = parseInt(String(v || "").replace(/[^0-9]/g, ""), 10);
    return isFinite(n) ? n : 0;
  }

  var SERVICIO = { create_order: "No Registro", create_esim_order: "eSIM", create_rental_order: "Renta" };

  // Bold confirmó el pago (pantalla de regreso). Una sola vez por pedido.
  function compra(o) {
    if (!o || !o.numero_orden) return;
    var k = "zg_px_" + o.numero_orden;
    try { if (localStorage.getItem(k)) return; localStorage.setItem(k, "1"); } catch (e) {}
    var pref = String(o.numero_orden).split("-")[0];
    evento("Purchase", {
      value: pesos(o.precio), currency: "COP",
      content_name: pref === "ESIM" ? "eSIM" : pref === "ORD" ? "No Registro" : "Renta",
    }, "compra-" + o.numero_orden);
  }

  // ---------- Agrega la fuente a los pedidos y registros, y avisa al píxel ----------
  var fetchOriginal = window.fetch;
  if (typeof fetchOriginal === "function") {
    window.fetch = function (url, init) {
      var accion = "", datos = null;
      try {
        if (init && typeof init.body === "string" && init.body.charAt(0) === "{" &&
            /"action"\s*:\s*"(register_client|create_order|create_esim_order|create_rental_order)"/.test(init.body)) {
          datos = JSON.parse(init.body);
          accion = datos.action;
          var f = fuente();
          if (f && !datos.fuente) {
            datos.fuente = f;
            init = Object.assign({}, init, { body: JSON.stringify(datos) });
          }
        }
      } catch (e) { accion = ""; }
      var p = fetchOriginal.call(window, url, init);
      if (!accion) return p;
      p.then(function (r) {
        r.clone().json().then(function (d) {
          if (!d || !d.success) return;
          if (accion === "register_client") return evento("CompleteRegistration", { content_name: "PIN" });
          var info = { value: pesos(d.precio || datos.precio), currency: "COP", content_name: SERVICIO[accion] || accion };
          if (String(datos.metodo_pago).toLowerCase() === "bold") evento("InitiateCheckout", info, "pago-" + (d.numero_orden || ""));
          else evento("Lead", info, "pedido-" + (d.numero_orden || ""));
        }).catch(function () {});
      }).catch(function () {});
      return p;
    };
  }

  window.ZGMedir = { fuente: fuente, evento: evento, compra: compra, pixel: PIXEL_ID };
})();
