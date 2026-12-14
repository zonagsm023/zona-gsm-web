// Entrega el APK más nuevo desde zonagsm.site. El archivo vive en las versiones de GitHub (pesa más de los 25 MB que admite Pages),
// pero el cliente nunca sale de la página: aquí se lee y se le pasa tal cual, con soporte para reanudar (Range).
const ORIGEN = "https://github.com/zonagsm023/zona-gsm-web/releases/download/";

export async function entregarApk({ request, env }, version, nombre) {
  if (request.method !== "GET" && request.method !== "HEAD") return new Response("No permitido", { status: 405, headers: { Allow: "GET, HEAD" } });
  try {
    const d = await (await env.ASSETS.fetch(new URL(version, request.url))).json();
    if (!String(d.url).startsWith(ORIGEN)) throw new Error("enlace inesperado");
    const pide = new Headers({ "User-Agent": "ZonaGSM-Web" });
    for (const k of ["Range", "If-Range"]) if (request.headers.has(k)) pide.set(k, request.headers.get(k));
    const r = await fetch(d.url, { method: request.method, headers: pide });
    if (r.status !== 200 && r.status !== 206 && r.status !== 416) throw new Error("GitHub " + r.status);
    const h = new Headers({ "Content-Type": "application/vnd.android.package-archive", "Content-Disposition": `attachment; filename="${nombre}"`, "Cache-Control": "no-cache", "X-Content-Type-Options": "nosniff" });
    for (const k of ["Content-Length", "Content-Range", "Accept-Ranges", "ETag", "Last-Modified"]) if (r.headers.has(k)) h.set(k, r.headers.get(k));
    return new Response(r.body, { status: r.status, headers: h });
  } catch (e) {
    console.error("apk", nombre, e && e.message);
    return new Response("No se pudo descargar la app en este momento. Intenta de nuevo en unos minutos.", { status: 502, headers: { "Content-Type": "text/plain; charset=utf-8" } });
  }
}
