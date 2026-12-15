/* Zona GSM — Contador de visitas: avisa al Worker que hay alguien en la página (al abrirla y cada 2 minutos mientras se vea).
 * No guarda nada en el equipo ni manda datos de la persona. El navegador donde se abrió el administrador no cuenta. */
(function () {
  "use strict";
  if (/(?:^|;\s*)zg_admin=1/.test(document.cookie) || typeof fetch !== "function") return;
  function avisar() {
    if (document.hidden) return;
    fetch("https://telegram-zonagsm.zonagsm023.workers.dev/?action=visita", { cache: "no-store", credentials: "omit" }).catch(function () {});
  }
  avisar();
  setInterval(avisar, 120000);
  document.addEventListener("visibilitychange", avisar);
})();
