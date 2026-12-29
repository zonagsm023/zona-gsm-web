/* Zona GSM — formas de pago en las páginas de pedido (No Registros, eSIM, Rentas).
 * Salen del admin (pestaña «Formas de pago»): lo que el dueño cambie se ve aquí solo.
 * Si no cargan, quedan los botones que ya trae la página. */
(function () {
  "use strict";
  var WORKER = "https://telegram-zonagsm.zonagsm023.workers.dev";
  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }
  var lista = [];
  function copiar(t, nombre) {
    if (typeof window.copyText === "function") return window.copyText(t, nombre);
    if (navigator.clipboard) navigator.clipboard.writeText(t);
  }
  function verQr(i) {
    var m = lista[i], ov = document.getElementById("payQrOverlay");
    if (!m || !ov) return;
    var img = document.getElementById("payQrModalImg"), tit = document.getElementById("payQrModalTitle"), desc = document.getElementById("payQrModalDesc"), b = document.getElementById("payQrCopyBtn");
    if (tit) tit.textContent = "QR " + m.nombre + (m.dato ? " · " + m.dato : "");
    if (img) { img.src = m.qr; img.alt = "QR " + m.nombre; }
    if (desc) desc.textContent = [m.titular, m.nota].filter(Boolean).join(" · ");
    if (b) {
      b.style.display = m.dato ? "" : "none";
      b.textContent = "Copiar " + m.dato;
      b.onclick = function (e) { e.preventDefault(); e.stopPropagation(); copiar(m.dato, m.nombre); };
    }
    ov.classList.add("open");
  }
  function pintar() {
    var cajas = document.querySelectorAll("#imeiPayBox .pay-btns, #esimPayBox .pay-btns, #rentPayBox .pay-btns");
    Array.prototype.forEach.call(cajas, function (c) {
      if (!lista.length) { c.innerHTML = '<span style="font-size:13px;line-height:1.45;color:#334155">Envía tu pedido y te escribimos por WhatsApp para decirte cómo pagar.</span>'; return; }
      c.innerHTML = lista.map(function (m, i) {
        return (m.dato ? '<button type="button" class="pay-chip-btn" data-zgm-copiar="' + i + '">' + esc(m.nombre) + ": " + esc(m.dato) + (m.titular ? " (" + esc(m.titular) + ")" : "") + "</button>" : '<span class="pay-chip-btn">' + esc(m.nombre) + "</span>") +
          (m.qr ? '<button type="button" class="pay-qr-mini-btn" data-zgm-qr="' + i + '"><svg width="13" height="13"><use href="#icon-qr"/></svg><span>QR ' + esc(m.nombre) + "</span></button>" : "");
      }).join("");
    });
  }
  document.addEventListener("click", function (e) {
    var b = e.target.closest && e.target.closest("[data-zgm-copiar],[data-zgm-qr]");
    if (!b) return;
    var i = Number(b.getAttribute("data-zgm-copiar") || b.getAttribute("data-zgm-qr"));
    if (b.hasAttribute("data-zgm-qr")) verQr(i); else copiar(lista[i].dato, lista[i].nombre);
  });
  fetch(WORKER + "?action=get_metodos", { cache: "no-store" })
    .then(function (r) { return r.json(); })
    .then(function (d) {
      if (!d || !d.success || !Array.isArray(d.metodos)) return;
      // El dueño puede apagar la llave al pedir (interruptor del admin) sin quitarla de la página Pagos.
      lista = d.metodos.filter(function (m) { return d.llave !== false || !/llave|bre-?b/i.test(m.nombre); });
      if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", pintar); else pintar();
    })
    .catch(function () {});
})();
