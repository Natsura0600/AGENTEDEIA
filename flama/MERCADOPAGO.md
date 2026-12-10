# Mercado Pago Checkout Pro: cómo activarlo

El sistema ya está listo. Mientras no haya credenciales funciona en **modo demo**: los pedidos entran a cocina sin pagar y el cliente ve su link de seguimiento. Todo lo demás (panel, caja, stock) funciona igual.

## Activar el cobro online
1. En Mercado Pago Developers crear la aplicación de Flama (Checkout Pro) y copiar el **Access Token** de producción.
2. En Vercel, proyecto de Flama, cargar las variables de entorno:
   - `MP_ACCESS_TOKEN`: el Access Token. Con solo esto el cobro queda activo.
   - `PUBLIC_URL`: la dirección final de la web (ej. `https://flama.com.ar`). De ahí salen los links de vuelta y el aviso de pago.
   - `MP_WEBHOOK_SECRET` (recomendado): la clave secreta del webhook, que muestra Mercado Pago al configurar las notificaciones.
3. En Mercado Pago, Tus integraciones, Webhooks: URL `https://<PUBLIC_URL>/api/mp`, evento **Pagos**.
4. Volver a desplegar.

## Cómo funciona
- El cliente confirma el pedido en la web, el servidor calcula el total desde la carta y crea el link de pago (el monto nunca viene del navegador).
- El pedido queda "Esperando pago". Cuando Mercado Pago avisa un pago aprobado, el sistema vuelve a consultar el pago a Mercado Pago, controla que el monto cubra el pedido y recién ahí lo pasa a cocina.
- Si el cliente cierra la ventana sin pagar, el link de seguimiento tiene el botón "Pagar con Mercado Pago" (el link vence a las 2 horas). Un empleado también puede marcar el pago a mano desde Pedidos.

## Para probar sin plata real
- Poner `MP_SANDBOX=1` y usar el Access Token de usuario de prueba, o `MODO_DEMO=1` para volver al modo sin pago aunque haya credenciales.
