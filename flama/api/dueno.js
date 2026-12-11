// Panel del dueño: resumen de caja, stock y recetas, personal, menú (precios, agotados, fotos) y ajustes.
import { redis } from "../lib/redis.js";
import { autorizar, leerUsuarios, publicos, crearUsuario, cambiarClave, darDeBaja, eliminarUsuario, reactivar } from "../lib/auth.js";
import { cajaHoy, cajaMes, listOrders } from "../lib/orders.js";
import { getStock, guardarIngredientes, guardarRecetas, mover, movimientos, bajos } from "../lib/stock.js";
import { empleados, guardarEmpleado, borrarEmpleado, resumenMes, trabajandoAhora, editarFichaje, mesDe, importarFichajes } from "../lib/personal.js";
import { getMenu, guardarCarta } from "../lib/menu.js";
import { sumarJSON, moverStock, usandoScripts } from "../lib/atomico.js";
import { leerAlertas, marcarVistas } from "../lib/errores.js";
import { estadoRespaldos, guardarRespaldoMensual } from "../lib/respaldo.js";

export const config = { api: { bodyParser: { sizeLimit: "3mb" } } };
const mesOk = (m) => (/^\d{4}-\d{2}$/.test(m || "") ? m : mesDe());
// Ids seguros (evita "__proto__" y similares) y números con tope
const ID = /^[a-z0-9_-]{1,40}$/;
const idOk = (x) => { const v = String(x || ""); if (!ID.test(v) || v === "__proto__" || v === "constructor" || v === "prototype") throw new Error("Identificador inválido"); return v; };
const num = (v, max = 1e7) => { const n = Number(v); if (!isFinite(n) || Math.abs(n) > max) throw new Error("Número inválido"); return n; };
const slug = (s) => String(s || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 24);

export default async function handler(req, res) {
  if (!(await autorizar(req, res, "dueno"))) return;
  try {
    if (req.method === "GET") return res.json(await leer(req.query.op, req.query));
    const b = req.body || {};
    const importacion = await escribir(b, req.usuario);
    return res.json({ ok: true, ...(importacion ? { importacion } : {}), ...(await leer(b.vista || "", b)) });
  } catch (e) {
    return res.status(400).json({ error: e.message });
  }
}

async function leer(op, q) {
  if (op === "resumen") {
    const mes = mesOk(q.mes);
    const [hoy, dias, ord] = await Promise.all([cajaHoy(), cajaMes(mes), listOrders()]);
    const prod = {};
    for (const d of dias) for (const [k, v] of Object.entries(d.productos || {})) prod[k] = (prod[k] || 0) + v;
    const top = Object.entries(prod).sort((a, b) => b[1] - a[1]).slice(0, 8);
    // Detalle del día: cada pedido de hoy y a qué grupo de plata pertenece (para que la caja se pueda seguir peso por peso)
    const grupo = { enCurso: { n: 0, monto: 0 }, esperando: { n: 0, monto: 0 }, cancelados: { n: 0, monto: 0 } }, porHora = {};
    for (const o of ord) {
      const g = ["programado", "en_preparacion", "listo", "en_camino"].includes(o.estado) ? "enCurso" : ["pago_pendiente", "pago_a_verificar"].includes(o.estado) ? "esperando" : o.estado === "cancelado" ? "cancelados" : null;
      if (g) { grupo[g].n++; grupo[g].monto += o.total || 0; }
      if (o.estado !== "cancelado") { const h = Number(new Date(o.createdAt).toLocaleString("en-US", { timeZone: "America/Argentina/Buenos_Aires", hour: "numeric", hour12: false })) % 24; porHora[h] = (porHora[h] || 0) + 1; }
    }
    const pedidos = ord.map((o) => ({ id: o.id, t: o.createdAt, nombre: o.nombre || "", entrega: o.entrega, canal: o.canal, pago: o.pago || null, estado: o.estado, total: o.total || 0, envio: o.envio || 0, por: o.por || null })).sort((a, b) => b.t - a.t);
    return { mes, hoy, dias, top, ...grupo, porHora, pedidos };
  }
  if (op === "stock") {
    const { ing, rec } = await getStock();
    const c = await getMenu(true);
    const productos = [
      ...c.productos.filter((p) => p.estado !== "oculto").map((p) => ({ id: p.id, nombre: p.nombre, tams: p.tipo === "tamanos" ? ["simple", "doble"] : ["unidad"] })),
      ...c.extras.map((e) => ({ id: e.id, nombre: e.nombre, tams: ["unidad"] })),
    ];
    return { ing, rec, productos, bajos: bajos(ing), movimientos: (await movimientos()).slice(0, 60) };
  }
  if (op === "personal") {
    const mes = mesOk(q.mes);
    const [r, ahora] = await Promise.all([resumenMes(mes), trabajandoAhora()]);
    return { mes, ...r, ahora };
  }
  if (op === "menu") {
    const [carta, fotos] = await Promise.all([getMenu(true), redis.get("flama:fotos")]);
    return { carta, fotos: JSON.parse(fotos || "{}") };
  }
  // Chequeo de mantenimiento: confirma que Upstash corre los scripts atómicos (caja y stock)
  if (op === "diag") {
    const k = `flama:diag:${Date.now()}`;
    await Promise.all(Array.from({ length: 10 }, () => sumarJSON(k, { n: 1, sub: { a: 2 } }, 60)));
    const r = JSON.parse(await redis.get(k)); await redis.del(k);
    const sk = `flama:diag:st:${Date.now()}`, lk = sk + ":log";
    await redis.set(sk, JSON.stringify({ x: { nombre: "x", cant: 10 } }), { ex: 60 });
    await Promise.all(Array.from({ length: 5 }, () => moverStock(sk, lk, { x: -1 }, { t: Date.now(), tipo: "diag" }, 60)));
    const st = JSON.parse(await redis.get(sk)); await redis.del(sk, lk);
    return { scripts: usandoScripts(), caja: r.n === 10 && r.sub.a === 20, stock: st.x.cant === 5 };
  }
  if (op === "alertas") {
    const [a, r] = await Promise.all([leerAlertas(), estadoRespaldos()]);
    return { alertas: a.items, nuevas: a.nuevas, respaldos: r };
  }
  if (op === "ajustes") {
    return { usuarios: publicos(await leerUsuarios()) };
  }
  return {};
}

async function escribir(b, yo) {
  switch (b.op) {
    case "alertasVistas": await marcarVistas(); return;
    case "respaldoAhora": await guardarRespaldoMensual(); return;
    // ---- stock ----
    case "mov": { // ingreso (+), merma (−) o conteo (fija el valor real)
      const { ing } = await getStock();
      const iid = idOk(b.ing); if (!Object.hasOwn(ing, iid)) throw new Error("No existe ese ingrediente");
      if (!["ingreso", "merma", "conteo"].includes(b.tipo)) throw new Error("Movimiento inválido");
      const n = num(b.cant, 1e6), it = ing[iid];
      const delta = b.tipo === "conteo" ? n - Number(it.cant) : b.tipo === "merma" ? -Math.abs(n) : Math.abs(n);
      await mover({ [iid]: delta }, b.tipo, String(b.nota || "").slice(0, 120)); return;
    }
    case "ing": { // crear o editar ingrediente (nombre, unidad, mínimo)
      const { ing } = await getStock();
      const id = b.id ? idOk(b.id) : slug(b.nombre);
      if (!id || !String(b.nombre || "").trim()) throw new Error("Falta el nombre");
      if (!b.id && Object.keys(ing).length >= 60) throw new Error("Máximo 60 ingredientes");
      if (!b.id && ing[id]) throw new Error("Ya existe un ingrediente con ese nombre");
      ing[id] = { nombre: String(b.nombre).trim().slice(0, 40), unidad: String(b.unidad || "unidades").trim().slice(0, 20), cant: Object.hasOwn(ing, id) ? ing[id].cant : num(b.cant || 0, 1e6), min: Math.max(0, num(b.min || 0, 1e6)) };
      await guardarIngredientes(ing); return;
    }
    case "ing_borrar": {
      const { ing, rec } = await getStock(); const iid = idOk(b.id); delete ing[iid];
      for (const p of Object.values(rec)) for (const t of Object.values(p)) delete t[iid];
      await guardarIngredientes(ing); await guardarRecetas(rec); return;
    }
    case "recetas": { // { id: { simple: {pan:1,...}, doble: {...} } }
      const { rec } = await getStock();
      for (const [pidRaw, tams] of Object.entries(b.recetas || {})) {
        const pid = idOk(pidRaw);
        rec[pid] = Object.hasOwn(rec, pid) ? rec[pid] : {};
        for (const [t, r] of Object.entries(tams || {})) {
          if (!["simple", "doble", "unidad"].includes(t)) throw new Error("Tamaño inválido");
          rec[pid][t] = Object.fromEntries(Object.entries(r || {}).map(([k, v]) => [idOk(k), Math.min(100, Math.max(0, Number(v) || 0))]).filter(([, v]) => v > 0));
        }
      }
      await guardarRecetas(rec); return;
    }
    // ---- personal ----
    case "emp": await guardarEmpleado(b.emp || {}); return;
    case "emp_borrar": await borrarEmpleado(String(b.id || "")); return;
    case "fich_importar": { // archivo que baja el reloj; simular=true solo muestra qué pasaría
      const txt = String(b.texto || "");
      if (txt.length > 2e6) throw new Error("El archivo es muy grande. Exportá un mes por vez.");
      return importarFichajes(txt, !b.simular);
    }
    case "fich": await editarFichaje({ mes: mesOk(b.mes), id: b.id, inT: b.in, outT: b.out, emp: b.emp, borrar: b.borrar }); return;
    // ---- menú ----
    case "carta": await guardarCarta(b.carta); return;
    case "foto": { // imagen ya achicada en el navegador (webp/jpeg en base64)
      b.id = String(b.id || "").replace(/[^a-z0-9-]/gi, "").slice(0, 40); if (!b.id) throw new Error("Producto inválido");
      const fotos = JSON.parse((await redis.get("flama:fotos")) || "{}");
      if (b.borrar) { await redis.del(`flama:foto:${b.id}`); delete fotos[b.id]; }
      else {
        const m = String(b.data || "").match(/^data:(image\/(webp|jpeg|png));base64,([A-Za-z0-9+/=]+)$/);
        if (!m) throw new Error("Imagen inválida");
        if (m[3].length > 700000) throw new Error("La foto es muy pesada");
        await redis.set(`flama:foto:${b.id}`, `${m[1]}|${m[3]}`);
        fotos[b.id] = Date.now().toString(36);
      }
      await redis.set("flama:fotos", JSON.stringify(fotos)); await redis.incr("flama:menuv"); return;
    }
    // ---- ajustes ----
    // ---- usuarios ----
    case "usuario": {
      const u = String(b.usuario || "").toLowerCase();
      if (b.accion === "crear") { await crearUsuario({ usuario: u, nombre: b.nombre, rol: b.rol, clave: b.clave }); return; }
      if (b.accion === "clave") { await cambiarClave(u, b.clave); return; }
      if (b.accion === "baja") { await darDeBaja(u, yo.u); return; }
      if (b.accion === "eliminar") { await eliminarUsuario(u, yo.u); return; }
      if (b.accion === "alta") { await reactivar(u); return; }
      throw new Error("Acción inválida");
    }
    default: throw new Error("Operación desconocida");
  }
}
