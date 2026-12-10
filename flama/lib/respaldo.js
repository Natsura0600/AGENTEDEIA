// Respaldo completo del negocio en un archivo (JSON). No incluye contraseñas ni sesiones.
// Se guarda solo el día 1 de cada mes (api/cron.js) y se puede bajar a mano desde el panel del dueño.
import { redis } from "./redis.js";
import { empleados } from "./personal.js";

const K = (s) => `flama:${s}`;
const MESES = 13;
const AR = "America/Argentina/Buenos_Aires";
export const mesActual = (t = Date.now()) => new Date(t).toLocaleDateString("en-CA", { timeZone: AR }).slice(0, 7);

function mesesAtras(n) {
  const [y, m] = mesActual().split("-").map(Number);
  return Array.from({ length: n }, (_, i) => { const d = new Date(Date.UTC(y, m - 1 - i, 1)); return d.toISOString().slice(0, 7); });
}
const diasDe = (mes) => { const [y, m] = mes.split("-").map(Number); return Array.from({ length: new Date(y, m, 0).getDate() }, (_, i) => `${mes}-${String(i + 1).padStart(2, "0")}`); };
const j = (v) => { try { return JSON.parse(v); } catch { return null; } };

export async function armarRespaldo() {
  const meses = mesesAtras(MESES);
  const fechas = meses.flatMap(diasDe);
  const [carta, stock, recetas, caja, fich, emps] = await Promise.all([
    redis.get(K("carta")).catch(() => null), redis.get(K("stock")).catch(() => null), redis.get(K("recetas")).catch(() => null),
    redis.mget(...fechas.map((f) => K(`caja:${f}`))), redis.mget(...meses.map((m) => K(`fich:${m}`))), empleados(),
  ]);
  const cajaPorDia = {}; fechas.forEach((f, i) => { const d = j(caja[i]); if (d) cajaPorDia[f] = d; });
  const fichajes = {}; meses.forEach((m, i) => { const d = j(fich[i]); if (d?.length) fichajes[m] = d; });
  return { sistema: "flama", version: 1, creado: new Date().toISOString(), carta: j(carta), stock: j(stock), recetas: j(recetas), empleados: emps, caja: cajaPorDia, fichajes };
}

export async function guardarRespaldoMensual() {
  const mes = mesActual(), r = await armarRespaldo();
  await redis.set(K(`resp:${mes}`), JSON.stringify(r), { ex: 60 * 60 * 24 * 400 });
  await redis.set(K("resp:ultimo"), JSON.stringify({ mes, t: Date.now() }));
  return { mes, bytes: JSON.stringify(r).length };
}
export const leerRespaldo = async (mes) => j(await redis.get(K(`resp:${mes}`)));
export async function estadoRespaldos() {
  const meses = mesesAtras(MESES);
  const [ult, desc, ...vals] = await redis.mget(K("resp:ultimo"), K("resp:descarga"), ...meses.map((m) => K(`resp:${m}`)));
  return { ultimo: j(ult), descarga: Number(desc) || 0, meses: meses.filter((_, i) => vals[i]) };
}
export const anotarDescarga = () => redis.set(K("resp:descarga"), String(Date.now()));
