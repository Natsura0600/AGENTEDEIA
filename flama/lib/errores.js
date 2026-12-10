// Registro de fallas para la pestaña "Alertas" del panel del dueño.
// Guarda solo lo que falló (no datos de clientes) y no gasta nada mientras todo anda bien.
import { redis } from "./redis.js";

const K = "flama:err", VISTO = "flama:err:visto";
const DIAS = 60 * 60 * 24 * 30;

export async function registrarError(origen, e, nivel = "error") {
  try {
    const msg = String(e?.message || e || "").replace(/\s+/g, " ").slice(0, 180);
    await redis.lpush(K, JSON.stringify({ t: Date.now(), o: String(origen).slice(0, 40), m: msg, n: nivel }));
    await redis.ltrim(K, 0, 49);
    await redis.expire(K, DIAS);
  } catch { /* si la base está caída no hay dónde anotar: queda en los logs de Vercel */ }
}

// Envuelve una API: lo que se rompe sin controlar (o responde 5xx) queda anotado y el cliente recibe un error limpio.
export function conRegistro(origen, handler) {
  return async (req, res) => {
    const status = res.status.bind(res);
    try { return await handler(req, res); }
    catch (e) {
      console.error(origen, e);
      await registrarError(origen, e);
      if (!res.headersSent) return status(500).json({ error: "Algo falló. Probá de nuevo en un momento." });
    }
  };
}

export async function leerAlertas() {
  const [lista, visto] = await Promise.all([redis.lrange(K, 0, 49), redis.get(VISTO)]);
  const vistoT = Number(visto) || 0;
  const items = lista.map((x) => { try { return JSON.parse(x); } catch { return null; } }).filter(Boolean);
  return { items, nuevas: items.filter((x) => x.t > vistoT).length };
}
export const marcarVistas = () => redis.set(VISTO, String(Date.now()));
