// Zona y costo de envío para una dirección escrita (lo usa el carrito de la web y el panel del dueño).
// GET /api/envio?dir=Belgrano 1234
import { redis } from "../lib/redis.js";
import { getMenu } from "../lib/menu.js";
import { detectarZona, sugerir, origenLocal, linkMapa } from "../lib/geo.js";
import { sesionDe, autorizar, limite, ipDe } from "../lib/auth.js";

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  const c = await getMenu();
  // Panel del dueño: dónde quedó ubicado el local
  if (req.query.origen) {
    if (!(await autorizar(req, res, "dueno"))) return;
    const o = await origenLocal(await getMenu(true));
    return res.json({ ...o, mapa: linkMapa(o) });
  }
  const dir = String(req.query.dir || "").slice(0, 160);
  const sug = !!req.query.sug;
  if (dir.trim().length < (sug ? 3 : 4)) return res.status(400).json({ error: "Escribí calle y número" });
  // Freno simple contra abuso: 30 consultas por minuto por IP
  if (!(await limite(`envio:${ipDe(req)}`, 30, 60))) return res.status(429).json({ error: "Muchas consultas, probá en un minuto" });
  try {
    // ?sug=1: opciones para que el cliente elija (barrios privados y direcciones)
    if (sug) { const r = await sugerir(dir, c); res.setHeader("Cache-Control", "public, s-maxage=60"); return res.json(r); }
    // ?debug=1 con la clave del dueño: muestra qué encontró cada buscador
    if (req.query.debug && (await sesionDe(req))?.rol === "dueno") { const diag = {}; const r = await detectarZona(dir, c, diag); return res.json({ ...r, diag }); }
    const r = await detectarZona(dir, c);
    res.setHeader("Cache-Control", "public, s-maxage=60");
    res.json(r);
  } catch (e) {
    console.error(e);
    res.status(502).json({ encontrada: false, error: "No pudimos buscar la dirección" });
  }
}
