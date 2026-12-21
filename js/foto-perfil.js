/* Zona GSM — foto de perfil del cliente en "Mis pedidos" (No Registros, eSIM, Rentas).
   La foto se achica en el navegador (400 px, JPG) y se guarda con el PIN del cliente. La ve el admin. */
(function () {
  "use strict";
  var WORKER = "https://telegram-zonagsm.zonagsm023.workers.dev";
  var COLORES = ["#7c3aed", "#0891b2", "#ea580c", "#16a34a", "#db2777", "#2563eb", "#ca8a04", "#475569"];
  var caja = null, foto = "", cargadoPara = "";

  function sesion() {
    try {
      var m = document.cookie.match(/(?:^|; )zg_cliente_v2=([^;]*)/);
      var s = m ? JSON.parse(decodeURIComponent(m[1])) : null;
      return s && s.pin && s.celular && Date.now() < Number(s.expiresAt) ? s : null;
    } catch (_) { return null; }
  }
  function esc(t) { return String(t == null ? "" : t).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }
  function post(body) {
    return fetch(WORKER, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
      .then(function (r) { return r.json(); });
  }

  function pintar(s, msg) {
    var ini = String(s.nombre || "?").trim().split(/\s+/).slice(0, 2).map(function (x) { return x[0] || ""; }).join("").toUpperCase();
    var col = COLORES[String(s.celular).split("").reduce(function (a, c) { return a + c.charCodeAt(0); }, 0) % COLORES.length];
    var av = /^https:\/\//.test(foto)
      ? '<img src="' + esc(foto) + '" alt="" style="width:44px;height:44px;border-radius:50%;object-fit:cover;display:block">'
      : '<span style="width:44px;height:44px;border-radius:50%;display:grid;place-items:center;color:#fff;font-weight:800;background:' + col + '">' + esc(ini) + "</span>";
    caja.innerHTML =
      '<label style="display:flex;align-items:center;gap:10px;cursor:pointer">' +
      '<span style="position:relative;flex:none">' + av +
      '<span style="position:absolute;right:-2px;bottom:-2px;width:18px;height:18px;border-radius:50%;background:#2563eb;border:2px solid #fff;font-size:9px;display:grid;place-items:center">📷</span></span>' +
      '<span style="flex:1;min-width:0"><b style="display:block;font-size:13.5px;color:#0f172a">' + esc(s.nombre || "Mi cuenta") + "</b>" +
      '<small style="color:#64748b;font-size:11.5px">' + esc(msg || (foto ? "Toca para cambiar tu foto" : "Toca para poner tu foto")) + "</small></span>" +
      '<input type="file" accept="image/*" style="display:none"></label>' +
      (foto ? '<button type="button" style="background:none;border:0;color:#b91c1c;font-size:11.5px;font-weight:700;cursor:pointer">Quitar</button>' : "");
    caja.querySelector("input").addEventListener("change", function (e) { var f = e.target.files && e.target.files[0]; if (f) subir(f); });
    var q = caja.querySelector("button");
    if (q) q.addEventListener("click", function () { guardar(null); });
  }

  function guardar(img) {
    var s = sesion();
    if (!s) return;
    pintar(s, "Guardando…");
    var body = { action: "foto_guardar", pin: s.pin, celular: s.celular };
    if (img) body.img = img; else body.quitar = true;
    post(body).then(function (d) {
      if (!d || !d.success) throw new Error(d && d.error || "No se pudo guardar la foto");
      foto = d.foto || "";
      pintar(s, img ? "¡Listo! Foto guardada" : "Quitaste tu foto");
    }).catch(function (e) { pintar(s, e.message || "No se pudo guardar la foto"); });
  }

  function subir(archivo) {
    var r = new FileReader();
    r.onload = function () {
      var im = new Image();
      im.onload = function () {
        var lado = Math.min(im.width, im.height), t = Math.min(400, lado), c = document.createElement("canvas");
        c.width = c.height = t;
        // Recorte cuadrado del centro
        c.getContext("2d").drawImage(im, (im.width - lado) / 2, (im.height - lado) / 2, lado, lado, 0, 0, t, t);
        guardar(c.toDataURL("image/jpeg", 0.78));
      };
      im.onerror = function () { var s = sesion(); if (s) pintar(s, "Esa imagen no se pudo abrir"); };
      im.src = r.result;
    };
    r.readAsDataURL(archivo);
  }

  var IDS = ["clientOrdersView", "esimClientOrdersView", "rentClientOrdersView"];
  function laVista() { for (var i = 0; i < IDS.length; i++) { var v = document.getElementById(IDS[i]); if (v) return v; } return null; }
  function revisar() {
    var vista = laVista(), s = sesion();
    if (!vista || !s || vista.style.display === "none") return;
    if (!caja || !vista.contains(caja)) {
      caja = document.createElement("div");
      caja.style.cssText = "display:flex;align-items:center;gap:8px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:14px;padding:8px 10px;margin-bottom:10px";
      vista.insertBefore(caja, vista.firstChild);
    }
    if (cargadoPara === s.celular) return;
    cargadoPara = s.celular;
    pintar(s);
    post({ action: "login_client", pin: s.pin, celular: s.celular }).then(function (d) {
      if (d && d.success && d.cliente) { foto = d.cliente.foto || ""; s.nombre = d.cliente.nombre || s.nombre; pintar(s); }
    }).catch(function () {});
  }

  function iniciar() {
    var vista = laVista();
    if (!vista) return;
    new MutationObserver(function () { if (vista.style.display === "none") cargadoPara = ""; revisar(); })
      .observe(vista, { attributes: true, attributeFilter: ["style"] });
    revisar();
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", iniciar); else iniciar();
})();
