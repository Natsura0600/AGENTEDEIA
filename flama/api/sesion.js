// Ingreso a los paneles: POST {usuario, clave} → cookie de sesión; GET → quién soy; DELETE → salir.
import { conRegistro, registrarError } from "../lib/errores.js";
import { ingresar, salir, sesionDe } from "../lib/auth.js";
import { esBot } from "../lib/bots.js";

async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method === "GET") {
    const s = await sesionDe(req);
    return s ? res.json({ usuario: s.u, nombre: s.nombre, rol: s.rol }) : res.status(401).json({ error: "Sin sesión" });
  }
  if (req.method === "DELETE") { await salir(req, res); return res.json({ ok: true }); }
  if (req.method !== "POST") return res.status(405).end();
  const o = req.headers.origin;
  if (o) { try { if (new URL(o).host !== req.headers.host) return res.status(403).json({ error: "Origen no permitido" }); } catch { return res.status(403).end(); } }
  if (await esBot(req)) return res.status(403).json({ error: "No pudimos verificar tu navegador. Recargá la página." });
  const b = (req.body && typeof req.body === "object") ? req.body : {};
  try { res.json(await ingresar(req, res, b.usuario, b.clave)); }
  catch (e) { res.status(e.status || 400).json({ error: e.message }); }
}
export default conRegistro("ingreso", handler);
