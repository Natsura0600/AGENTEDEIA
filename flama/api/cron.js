// Tarea programada de Vercel (vercel.json → crons): el día 1 de cada mes guarda el respaldo completo.
// Vercel la llama con "Authorization: Bearer CRON_SECRET"; sin ese secreto configurado no corre.
import { guardarRespaldoMensual } from "../lib/respaldo.js";
import { registrarError } from "../lib/errores.js";

export default async function handler(req, res) {
  const s = process.env.CRON_SECRET;
  if (!s) return res.status(503).json({ error: "Falta CRON_SECRET" });
  if (req.headers.authorization !== `Bearer ${s}`) return res.status(401).end();
  try { return res.json({ ok: true, ...(await guardarRespaldoMensual()) }); }
  catch (e) { await registrarError("respaldo mensual", e); return res.status(500).json({ error: "No se pudo guardar el respaldo" }); }
}
