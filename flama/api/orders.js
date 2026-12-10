// Panel de empleados (y del dueño): pedidos del día, cambios de estado, venta de mostrador.
// Consumo: si nada cambió, 1 comando por consulta. Si cambió, baja solo los pedidos que cambiaron.
import { conRegistro, registrarError } from "../lib/errores.js";
import { listOrders, cambiosDesde, getOrder, saveOrder, sumarCaja, contarCancelado, nextId, jornada, ESTADOS, conCandado } from "../lib/orders.js";
import { sincronizarStock, bajos } from "../lib/stock.js";
import { getMenu, calcular } from "../lib/menu.js";
import { redis } from "../lib/redis.js";
import { autorizar, ipDe, BLOQUEO, claveSesion } from "../lib/auth.js";

const PRIO = ["normal", "alta", "urgente"]; // prioridad en cocina, la elige quien carga la venta en el mostrador
const parse = (v) => { try { return JSON.parse(v); } catch { return null; } };

async function handler(req, res) {
  const body = (req.method === "POST" && req.body && typeof req.body === "object") ? req.body : {};

  if (req.method === "GET") {
    // Sesión, versión, bloqueo y stock en 1 solo comando
    const ks = claveSesion(req) || "flama:ses:-";
    const [v, bl, stock, ses] = await redis.mget("flama:ver", BLOQUEO(ipDe(req)), "flama:stock", ks);
    const quien = await autorizar(req, res, "local", { bloqueo: bl, sesion: ses });
    if (!quien) return;
    const ver = String(v || 0), j = jornada();
    const stockBajo = bajos(parse(stock) || {});
    const cv = req.query.v, cj = req.query.j, desde = Number(req.query.desde) || 0;
    if (cv === ver && cj === j) return res.json({ same: true, ver, stockBajo });
    const ahora = Date.now();
    // Incremental solo si el panel ya tenía la jornada y la versión no volvió atrás (después de un borrado)
    const incremental = cv && cj === j && desde > 0 && Number(cv) <= Number(ver) && !req.query.full;
    const orders = incremental ? await cambiosDesde(j, desde) : await listOrders(j);
    return res.json({ ver, stockBajo, jornada: j, desde: ahora, full: !incremental, rol: quien, yo: req.usuario.nombre, ...(incremental ? {} : { estados: ESTADOS }), orders });
  }
  if (req.method !== "POST") return res.status(405).end();
  const quien = await autorizar(req, res, "local");
  if (!quien) return;

  // Venta de mostrador: ya está cobrada, entra directo a cocina y descuenta stock.
  if (body.mostrador) {
    const { items, pago, nombre, prioridad, motivo } = body.mostrador;
    if (!Array.isArray(items) || !items.length) return res.status(400).json({ error: "Agregá al menos un producto" });
    let calc;
    try { calc = calcular(items, "retiro", null, await getMenu()); } catch (e) { return res.status(400).json({ error: e.message }); }
    const o = {
      id: await nextId(), chat: "local:mostrador", canal: "mostrador", createdAt: Date.now(), jornada: jornada(),
      nombre: String(nombre || "").trim().slice(0, 40) || "Mostrador", entrega: "local", lineas: calc.lineas, envio: 0, total: calc.total, items: calc.items,
      pago: ["efectivo", "transferencia", "tarjeta"].includes(pago) ? pago : "efectivo", estado: "en_preparacion", pagoVerificadoPor: "local", por: req.usuario.nombre, prioridad: PRIO.includes(prioridad) ? prioridad : "normal", ...(PRIO.includes(prioridad) && prioridad !== "normal" && String(motivo || "").trim() ? { motivoPrio: String(motivo).replace(/\s+/g, " ").trim().slice(0, 40) } : {}),
    };
    await sincronizarStock(o);
    await saveOrder(o);
    return res.json({ ok: true, id: o.id, total: o.total });
  }

  const id = String(body.id || "").replace(/\D/g, "").slice(0, 12), estado = String(body.estado || "");
  // Cambiar la prioridad de un pedido que ya está cargado (sin cambiar su estado)
  if (id && body.prioridad !== undefined && !estado) {
    if (!PRIO.includes(body.prioridad)) return res.status(400).json({ error: "Prioridad inválida" });
    try {
      const r = await conCandado(id, async () => {
        const o = await getOrder(id);
        if (!o) return { error: "Ese pedido ya no existe", status: 404 };
        o.prioridad = body.prioridad; o.por = req.usuario.nombre;
        await saveOrder(o);
        return {};
      });
      if (r.error) return res.status(r.status).json({ error: r.error });
      return res.json({ ok: true, prioridad: body.prioridad });
    } catch (e) { return res.status(409).json({ error: e.message }); }
  }
  if (!id || !ESTADOS[estado]) return res.status(400).json({ error: "Pedido o estado inválido" });
  try {
    const r = await conCandado(id, async () => {
      const o = await getOrder(id);
      if (!o) return { error: "Ese pedido ya no existe", status: 404 };
      const antes = o.estado;
      if (antes === estado) return { o, igual: true };
      const pagoManual = ["pago_pendiente", "pago_a_verificar"].includes(antes) && ["en_preparacion", "programado"].includes(estado);
      o.estado = estado;
      o.por = req.usuario.nombre; // quién hizo el último cambio
      if (pagoManual) o.pagoConfirmadoPor = req.usuario.nombre;
      if (["pago_pendiente", "pago_a_verificar"].includes(antes) && ["en_preparacion", "programado"].includes(estado) && !o.pagoVerificadoPor) o.pagoVerificadoPor = "local";
      if (antes === "pago_a_verificar" && estado === "en_preparacion") o.pagoVerificadoPor = "local";
      // La caja cuenta el pedido cuando se entrega; si después se cancela, se descuenta
      if (estado === "entregado" && !o.enCaja) { o.enCaja = true; await sumarCaja(o, 1); }
      if (estado === "cancelado") { if (o.enCaja) { o.enCaja = false; await sumarCaja(o, -1); } await contarCancelado(o); }
      await sincronizarStock(o);
      await saveOrder(o);
      return { o, pagoManual };
    });
    if (r.error) return res.status(r.status).json({ error: r.error });
    res.json({ ok: true, estado });
  } catch (e) { res.status(409).json({ error: e.message }); }
}
export default conRegistro("panel de pedidos", handler);
