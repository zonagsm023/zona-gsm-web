/* Zona GSM — Aviso con imagen que el dueño pone desde el admin. Sale en el centro al entrar, una vez al día por cliente
 * (vale para todas las páginas de zonagsm.site). Si pone otra imagen, sale de nuevo. */
(function () {
  "use strict";
  var W = "https://telegram-zonagsm.zonagsm023.workers.dev/";
  if (typeof fetch !== "function" || typeof HTMLDialogElement === "undefined" || /[?&]pago=/.test(location.search)) return; // volviendo de pagar no estorba
  function visto() { var m = /(?:^|;\s*)zg_aviso=([^;]*)/.exec(document.cookie); return m ? m[1] : ""; }
  fetch(W + "?action=get_aviso", { credentials: "omit" }).then(function (r) { return r.json(); }).then(function (d) {
    var hoy = new Date(), k = d.aviso + "-" + hoy.getFullYear() + "-" + (hoy.getMonth() + 1) + "-" + hoy.getDate();
    if (!d.aviso || visto() === k) return;
    var img = new Image(); img.alt = "Aviso de Zona GSM";
    img.onload = function () { mostrar(img, k); };
    img.src = W + "?action=aviso_img&id=" + d.aviso;
  }).catch(function () {});
  function mostrar(img, k) {
    // Si ya está haciendo un pedido o hay otra ventana, no lo interrumpe: sale la próxima vez que entre.
    if (document.querySelector("dialog[open], .open[id$='Overlay']")) return;
    var css = document.createElement("style");
    css.textContent = ".zg-aviso{border:0;padding:0;border-radius:18px;overflow:hidden;background:#fff;width:auto;max-width:min(92vw,620px);margin:auto;box-shadow:0 24px 60px rgba(0,0,0,.45)}.zg-aviso[open]{display:block;width:fit-content;text-align:center}" +
      ".zg-aviso::backdrop{background:rgba(5,8,18,.75)}.zg-aviso img{display:block;max-width:100%;max-height:calc(88vh - 78px);margin:0 auto}" +
      ".zg-aviso button{font:800 15px system-ui,sans-serif;cursor:pointer;border:0}.zg-aviso .e{margin:14px;min-width:190px;min-height:46px;border-radius:12px;background:#c81d4e;color:#fff}" +
      ".zg-aviso .x{position:absolute;top:10px;right:10px;width:40px;height:40px;border-radius:50%;background:rgba(11,16,32,.7);color:#fff;font-size:22px;line-height:1}";
    document.head.appendChild(css);
    var d = document.createElement("dialog"); d.className = "zg-aviso"; d.setAttribute("aria-label", "Aviso de Zona GSM");
    d.innerHTML = '<button type="button" class="e" autofocus>Entrar</button><button type="button" class="x" aria-label="Cerrar">×</button>';
    d.insertBefore(img, d.firstChild); document.body.appendChild(d);
    d.addEventListener("click", function (ev) { if (ev.target !== img) d.close(); });
    d.addEventListener("close", function () { d.remove(); });
    d.showModal();
    var h = location.hostname, dom = h === "zonagsm.site" || /\.zonagsm\.site$/.test(h) ? "; Domain=.zonagsm.site" : "";
    document.cookie = "zg_aviso=" + k + "; Max-Age=172800; Path=/" + dom + (location.protocol === "https:" ? "; Secure" : "") + "; SameSite=Lax";
  }
})();
