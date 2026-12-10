// Dirección pública del sistema (para los links de seguimiento y los avisos de Mercado Pago)
export const URL_PUBLICA = (process.env.PUBLIC_URL || "https://flama-demo.vercel.app").replace(/\/$/, "");
export const linkSeguimiento = (o) => (o.seg ? `${URL_PUBLICA}/pedido/${o.seg}` : null);
