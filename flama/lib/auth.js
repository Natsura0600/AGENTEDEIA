// Acceso a los paneles con usuario y contraseña.
// - Cada persona tiene su usuario. Roles: "dueno" (todo) y "empleado" (pedidos y fichero).
// - Las contraseñas se guardan con scrypt + sal (nunca en texto).
// - Al entrar se crea una sesión: el navegador guarda solo una cookie HttpOnly (no la puede leer ningún script)
//   y en Redis se guarda la huella SHA-256 de esa cookie, así una filtración de la base no sirve para entrar.
// - Primer ingreso: si todavía no hay usuarios, el dueño entra con usuario "dueno" y la clave OWNER_KEY de Vercel;
//   ese usuario queda creado y desde el panel del dueño se dan de alta los empleados.
// - Quien prueba contraseñas equivocadas queda bloqueado 15 minutos después de 30 intentos (por conexión)
//   y cada usuario se traba 15 minutos después de 10 intentos fallidos.
import { createHash, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { redis } from "./redis.js";

const produccion = process.env.VERCEL_ENV === "production";
const CLAVE_INICIAL = () => process.env.OWNER_KEY || (produccion ? null : "dueno-flama");
const K_USERS = "flama:usuarios";
const sha = (s) => createHash("sha256").update(String(s)).digest("hex");
const DUR = { dueno: 7 * 86400, empleado: 30 * 86400 }; // la tablet del local queda abierta un mes

export const ipDe = (req) => String(req.headers?.["x-forwarded-for"] || req.headers?.["x-real-ip"] || "x").split(",")[0].trim().slice(0, 64) || "x";
export const BLOQUEO = (ip) => `flama:bl:${ip}`;
const LIMITE = 30, VENTANA = 15 * 60;

// ---------- Contraseñas ----------
export function hashear(clave) {
  const sal = randomBytes(16);
  return `s1$${sal.toString("base64")}$${scryptSync(String(clave), sal, 32, { N: 16384, r: 8, p: 1 }).toString("base64")}`;
}
function verificar(clave, guardado) {
  try {
    const [v, sal, h] = String(guardado).split("$");
    if (v !== "s1") return false;
    const a = scryptSync(String(clave), Buffer.from(sal, "base64"), 32, { N: 16384, r: 8, p: 1 });
    return timingSafeEqual(a, Buffer.from(h, "base64"));
  } catch { return false; }
}
const igualTexto = (a, b) => !!a && !!b && timingSafeEqual(createHash("sha256").update(String(a)).digest(), createHash("sha256").update(String(b)).digest());

// ---------- Usuarios ----------
export async function leerUsuarios() {
  try { return JSON.parse((await redis.get(K_USERS)) || "{}"); } catch { return {}; }
}
const guardarUsuarios = (u) => redis.set(K_USERS, JSON.stringify(u));
export const NOMBRE_OK = /^[a-z0-9._-]{3,24}$/;
export function validarClave(c) {
  c = String(c || "");
  if (c.length < 8) return "La contraseña tiene que tener al menos 8 caracteres";
  if (c.length > 100) return "La contraseña es demasiado larga";
  return null;
}
export const publicos = (us) => Object.entries(us).map(([u, d]) => ({ usuario: u, nombre: d.nombre, rol: d.rol, activo: d.activo !== false, creado: d.creado, ultimo: d.ultimo || null }));

export async function crearUsuario({ usuario, nombre, rol, clave }) {
  usuario = String(usuario || "").trim().toLowerCase();
  if (!NOMBRE_OK.test(usuario)) throw new Error("El usuario va en minúsculas, sin espacios, de 3 a 24 letras o números");
  if (!["dueno", "empleado"].includes(rol)) throw new Error("Rol inválido");
  const e = validarClave(clave); if (e) throw new Error(e);
  const us = await leerUsuarios();
  if (us[usuario]) throw new Error("Ya existe un usuario con ese nombre");
  us[usuario] = { nombre: String(nombre || usuario).trim().slice(0, 40), rol, hash: hashear(clave), activo: true, creado: Date.now(), ses: [] };
  await guardarUsuarios(us);
  return publicos({ [usuario]: us[usuario] })[0];
}
export async function cambiarClave(usuario, clave) {
  const e = validarClave(clave); if (e) throw new Error(e);
  const us = await leerUsuarios(); const d = us[usuario]; if (!d) throw new Error("No existe ese usuario");
  await cerrarSesiones(d); d.hash = hashear(clave); d.ses = [];
  await guardarUsuarios(us);
}
export async function darDeBaja(usuario, quien) {
  const us = await leerUsuarios(); const d = us[usuario]; if (!d) throw new Error("No existe ese usuario");
  if (usuario === quien) throw new Error("No podés darte de baja a vos mismo");
  if (d.rol === "dueno" && Object.entries(us).filter(([u, x]) => x.rol === "dueno" && x.activo !== false && u !== usuario).length === 0) throw new Error("Tiene que quedar al menos un dueño activo");
  await cerrarSesiones(d); d.ses = []; d.activo = false;
  await guardarUsuarios(us);
}
export async function eliminarUsuario(usuario, quien) {
  const us = await leerUsuarios(); const d = us[usuario]; if (!d) throw new Error("No existe ese usuario");
  if (usuario === quien) throw new Error("No podés eliminarte a vos mismo");
  if (d.rol === "dueno" && d.activo !== false && Object.entries(us).filter(([u, x]) => x.rol === "dueno" && x.activo !== false && u !== usuario).length === 0) throw new Error("Tiene que quedar al menos un dueño activo");
  await cerrarSesiones(d); delete us[usuario];
  await guardarUsuarios(us);
}
export async function reactivar(usuario) {
  const us = await leerUsuarios(); const d = us[usuario]; if (!d) throw new Error("No existe ese usuario");
  d.activo = true; await guardarUsuarios(us);
}
async function cerrarSesiones(d) { if (d.ses?.length) await redis.del(...d.ses.map((h) => `flama:ses:${h}`)).catch(() => {}); }

// ---------- Sesiones ----------
const COOKIE = "flama_s";
export function tokenDe(req) {
  const c = String(req.headers?.cookie || "");
  const m = c.match(/(?:^|;\s*)flama_s=([A-Za-z0-9_-]{20,80})/);
  return m ? m[1] : null;
}
export const claveSesion = (req) => { const t = tokenDe(req); return t ? `flama:ses:${sha(t)}` : null; };
function cookie(res, valor, segundos) {
  res.setHeader("Set-Cookie", `${COOKIE}=${valor}; Path=/; HttpOnly; ${produccion || process.env.VERCEL ? "Secure; " : ""}SameSite=Strict; Max-Age=${segundos}`);
}

async function anotarFallo(ip) {
  try {
    const k = `flama:fa:${ip}:${Math.floor(Date.now() / (VENTANA * 1000))}`;
    const n = await redis.incr(k);
    if (n === 1) await redis.expire(k, VENTANA + 60);
    if (n >= LIMITE) await redis.set(BLOQUEO(ip), "1", { ex: VENTANA });
  } catch {}
}

// Ingreso. Devuelve {usuario, nombre, rol} o lanza un error con el mensaje para la pantalla.
export async function ingresar(req, res, usuario, clave) {
  const ip = ipDe(req);
  if (await redis.get(BLOQUEO(ip)).catch(() => null)) throw Object.assign(new Error("Demasiados intentos desde esta conexión. Probá en 15 minutos."), { status: 429 });
  usuario = String(usuario || "").trim().toLowerCase().slice(0, 24); clave = String(clave || "").slice(0, 100);
  const ku = `flama:fu:${usuario}:${Math.floor(Date.now() / (VENTANA * 1000))}`;
  if (Number(await redis.get(ku).catch(() => 0)) >= 10) throw Object.assign(new Error("Ese usuario quedó trabado por intentos fallidos. Probá en 15 minutos."), { status: 429 });
  let us = await leerUsuarios(), d = us[usuario];
  // Primer ingreso del dueño, cuando todavía no hay usuarios
  if (!Object.keys(us).length && usuario === "dueno" && igualTexto(clave, CLAVE_INICIAL())) {
    us = { dueno: { nombre: "Dueño", rol: "dueno", hash: hashear(clave), activo: true, creado: Date.now(), ses: [] } };
    await guardarUsuarios(us); d = us.dueno;
  } else if (!d || d.activo === false || !verificar(clave, d.hash)) {
    await anotarFallo(ip);
    try { if ((await redis.incr(ku)) === 1) await redis.expire(ku, VENTANA + 60); } catch {}
    throw Object.assign(new Error("Usuario o contraseña incorrectos"), { status: 401 });
  }
  const token = randomBytes(32).toString("base64url"), h = sha(token), dur = DUR[d.rol] || DUR.empleado;
  await redis.set(`flama:ses:${h}`, JSON.stringify({ u: usuario, nombre: d.nombre, rol: d.rol }), { ex: dur });
  d.ses = [...(d.ses || []), h].slice(-8); d.ultimo = Date.now();
  await guardarUsuarios(us);
  cookie(res, token, dur);
  return { usuario, nombre: d.nombre, rol: d.rol };
}
export async function salir(req, res) {
  const k = claveSesion(req);
  if (k) await redis.del(k).catch(() => {});
  cookie(res, "", 0);
}
export async function sesionDe(req, valor) {
  const k = claveSesion(req); if (!k) return null;
  const v = valor !== undefined ? valor : await redis.get(k).catch(() => null);
  try { return v ? JSON.parse(v) : null; } catch { return null; }
}

// Pedidos que cambian datos tienen que venir de esta misma web (además de la cookie SameSite=Strict)
function mismoOrigen(req) {
  if (req.method === "GET" || req.method === "HEAD") return true;
  const o = req.headers?.origin; if (!o) return true;
  try { return new URL(o).host === req.headers.host; } catch { return false; }
}

// Devuelve el rol o responde el error y devuelve null. Deja la persona en req.usuario.
// necesita: "local" (empleados o dueño) o "dueno".
// bloqueo / sesion: si el que llama ya los leyó en un mget, los pasa para no gastar otro comando.
export async function autorizar(req, res, necesita = "local", { bloqueo, sesion } = {}) {
  res.setHeader("Cache-Control", "no-store");
  if (!mismoOrigen(req)) { res.status(403).json({ error: "Origen no permitido" }); return null; }
  const s = await sesionDe(req, sesion);
  if (!s) { res.status(401).json({ error: "Tenés que ingresar con tu usuario" }); return null; }
  if (necesita === "dueno" && s.rol !== "dueno") { res.status(403).json({ error: "Esto es solo para el dueño" }); return null; }
  const bl = bloqueo !== undefined ? bloqueo : await redis.get(BLOQUEO(ipDe(req))).catch(() => null);
  if (bl) { res.status(429).json({ error: "Demasiados intentos con clave equivocada desde esta conexión. Probá en 15 minutos." }); return null; }
  req.usuario = s;
  return s.rol;
}

// Límite simple por ventana de tiempo (1 comando por llamada, 2 la primera vez de la ventana)
export async function limite(clave, max, segundos) {
  try {
    const k = `flama:rl:${clave}:${Math.floor(Date.now() / (segundos * 1000))}`;
    const n = await redis.incr(k);
    if (n === 1) await redis.expire(k, segundos + 30);
    return n <= max;
  } catch { return true; }
}
