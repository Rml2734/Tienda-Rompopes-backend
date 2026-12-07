const nodemailer = require('nodemailer');
const { getSettings } = require('./settings');
const { fmt } = require('./currency');

// Transporte de Gmail (EMAIL_USER y EMAIL_PASS vienen del .env)
const transporter = nodemailer.createTransport({
    service: 'gmail',
    auth: {
        user: process.env.EMAIL_USER,
        pass: process.env.EMAIL_PASS
    }
});

// ---------- Utilidades ----------

// Escapa texto para que nada que escriba un cliente se interprete como HTML en el correo
const esc = (value) => String(value ?? '').replace(/[&<>"']/g, c => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
));

// Dinero en la moneda del pedido ($12.99 o ₡6 500)
const money = (n, order) => fmt(n, order && order.currency);

const PAYMENT_LABELS = {
    'sinpe': 'SINPE Móvil',
    'cash': 'Pago contra entrega',
    'credit-card': 'Tarjeta de crédito/débito'
};

const STATUS_LABELS = {
    'pending': 'Pendiente',
    'processing': 'Procesando',
    'shipped': 'Enviado',
    'delivered': 'Entregado',
    'cancelled': 'Cancelado'
};

const COLOR = '#ff9f0d';

const layout = (title, body, businessName) => `
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 16px;">
        <h2 style="color: ${COLOR};">${esc(title)}</h2>
        ${body}
        <p style="margin-top: 24px;">Saludos,<br>El equipo de ${esc(businessName)}</p>
    </div>`;

const itemsTable = (order) => `
    <table style="width: 100%; border-collapse: collapse;">
        <tr style="background-color: #f8f9fa;">
            <th style="padding: 10px; text-align: left; border-bottom: 1px solid #ddd;">Producto</th>
            <th style="padding: 10px; text-align: right; border-bottom: 1px solid #ddd;">Precio</th>
            <th style="padding: 10px; text-align: center; border-bottom: 1px solid #ddd;">Cantidad</th>
            <th style="padding: 10px; text-align: right; border-bottom: 1px solid #ddd;">Total</th>
        </tr>
        ${(order.items || []).map(item => `
        <tr>
            <td style="padding: 10px; border-bottom: 1px solid #ddd;">${esc(item.name)}</td>
            <td style="padding: 10px; text-align: right; border-bottom: 1px solid #ddd;">${money(item.price, order)}</td>
            <td style="padding: 10px; text-align: center; border-bottom: 1px solid #ddd;">${esc(item.quantity)}</td>
            <td style="padding: 10px; text-align: right; border-bottom: 1px solid #ddd;">${money(item.price * item.quantity, order)}</td>
        </tr>`).join('')}
        <tr><td colspan="3" style="padding: 10px; text-align: right; font-weight: bold;">Subtotal:</td><td style="padding: 10px; text-align: right;">${money(order.subtotal, order)}</td></tr>
        <tr><td colspan="3" style="padding: 10px; text-align: right; font-weight: bold;">Envío:</td><td style="padding: 10px; text-align: right;">${order.shipping_pending ? 'Por cotizar' : (order.delivery_type === 'pickup' ? 'Retiro en local' : money(order.shipping, order))}</td></tr>
        <tr><td colspan="3" style="padding: 10px; text-align: right; font-weight: bold;">Total:</td><td style="padding: 10px; text-align: right; font-weight: bold;">${money(order.total, order)}</td></tr>
    </table>`;

// Monto en colones aproximado si la dueña configuró el tipo de cambio
const crcText = (total, settings, currency) => {
    const rate = Number(settings.crc_rate);
    if (!rate || currency === 'CRC') return ''; // si ya se cobra en colones, no hay equivalente que mostrar
    return ` (aprox. ₡${Math.round(Number(total) * rate).toLocaleString('es-CR')})`;
};

const sinpeInstructions = (order, settings) => {
    const wa = settings.whatsapp
        ? `<p>Podés enviar el comprobante por WhatsApp: <a href="https://wa.me/${esc(settings.whatsapp)}">+${esc(settings.whatsapp)}</a></p>`
        : '<p>Respondé a este correo con el comprobante.</p>';
    return `
        <div style="background: #fff8ec; border: 1px solid ${COLOR}; border-radius: 8px; padding: 14px; margin: 16px 0;">
            <h3 style="margin-top: 0;">Cómo pagar por SINPE Móvil</h3>
            <p>Enviá <strong>${money(order.total, order)}</strong>${crcText(order.total, settings, order.currency)} al número
               <strong>${esc(settings.sinpe_number)}</strong>${settings.sinpe_name ? ` a nombre de <strong>${esc(settings.sinpe_name)}</strong>` : ''}.</p>
            <p>En el detalle del SINPE escribí: <strong>Pedido #${esc(order.id)}</strong>.</p>
            ${wa}
            <p>Preparamos tu pedido cuando confirmemos el pago.</p>
        </div>`;
};

// Dónde se entrega (zona, retiro o por cotizar)
const deliveryLine = (order) => {
    if (order.delivery_type === 'pickup') return `<p><strong>Entrega:</strong> ${esc(order.delivery_place || 'Retiro en local')}</p>`;
    if (order.delivery_type === 'quote') return `<p><strong>Entrega:</strong> ${esc(order.delivery_place || 'Otro lugar')} (envío por cotizar)</p>`;
    if (order.delivery_type === 'zone') return `<p><strong>Entrega en:</strong> ${esc(order.delivery_place)} (${esc(order.delivery_zone)})</p>`;
    return '';
};

const paymentNote = (order, settings) => {
    if (order.shipping_pending) {
        return `<div style="background: #fff8ec; border: 1px solid ${COLOR}; border-radius: 8px; padding: 14px; margin: 16px 0;">
            <strong>Falta cotizar el envío.</strong>
            <p>${esc(settings.business_name)} le escribirá con el costo de envío y el total final de su pedido, y le explicará cómo pagar. Su pedido no se prepara hasta confirmar el total.</p>
        </div>`;
    }
    if (order.payment_method === 'sinpe') return sinpeInstructions(order, settings);
    if (order.payment_method === 'cash') return '<p><strong>Pago contra entrega:</strong> pagás cuando recibís tu pedido.</p>';
    return '<p><strong>Pago con tarjeta:</strong> recibido correctamente.</p>';
};

const send = async (options) => {
    if (!options.to) return;
    await transporter.sendMail(options);
};

// ---------- Correos ----------

// Confirmación de pedido: cliente y dueña
async function sendOrderConfirmation(order) {
    try {
        const settings = await getSettings();
        const name = settings.business_name;
        const payLabel = PAYMENT_LABELS[order.payment_method] || order.payment_method;

        // Correo para el CLIENTE
        await send({
            from: `"${name}" <${process.env.EMAIL_USER}>`,
            to: order.customer_email,
            subject: `Confirmación de pedido #${order.id} - ${name}`,
            html: layout('¡Gracias por tu pedido!', `
                <p>Hola ${esc(order.customer_name)},</p>
                <p>Recibimos tu pedido <strong>#${esc(order.id)}</strong>.</p>
                <h3>Resumen de tu pedido:</h3>
                ${itemsTable(order)}
                <h3>Información de envío:</h3>
                <p>${esc(order.customer_name)}<br>${esc(order.customer_address)}<br>${esc(order.customer_city)}<br>${esc(order.customer_phone || 'Teléfono no proporcionado')}</p>
                ${deliveryLine(order)}
                <p><strong>Método de pago:</strong> ${esc(payLabel)}</p>
                ${paymentNote(order, settings)}
                <p>Podés seguir tu pedido con tu número de pedido y tu correo.</p>
            `, name)
        });
        console.log('Email de confirmación enviado al cliente:', order.customer_email);

        // Correo para la DUEÑA (correo configurado en el panel)
        await send({
            from: `"Sistema de Pedidos" <${process.env.EMAIL_USER}>`,
            to: settings.notify_email,
            subject: `Nuevo pedido #${order.id} - ${order.customer_name}`,
            html: layout('¡Nuevo pedido recibido!', `
                <h3>Cliente</h3>
                <p><strong>Nombre:</strong> ${esc(order.customer_name)}<br>
                <strong>Email:</strong> ${esc(order.customer_email)}<br>
                <strong>Teléfono:</strong> ${esc(order.customer_phone)}<br>
                <strong>Dirección:</strong> ${esc(order.customer_address)}, ${esc(order.customer_city)}<br>
                <strong>Código postal:</strong> ${esc(order.customer_postal_code)}</p>
                <h3>Detalle del pedido #${esc(order.id)}</h3>
                ${itemsTable(order)}
                ${deliveryLine(order)}
                ${order.shipping_pending ? '<p><strong style="color:#d35400">ENVÍO POR COTIZAR:</strong> fijá el costo de envío en el panel (Pedidos) para avisarle el total al cliente.</p>' : ''}
                <p><strong>Método de pago:</strong> ${esc(payLabel)}${order.payment_method === 'sinpe' ? ' — <strong>pendiente de confirmar el pago</strong> (confirmalo en el panel cuando llegue el SINPE)' : ''}</p>
                <p><strong>Fecha:</strong> ${esc(new Date().toLocaleString('es-CR'))}</p>
                <p>Revisá el panel de administración para más detalles.</p>
            `, name)
        });
        console.log('Email de notificación de pedido enviado a la dueña');
    } catch (error) {
        console.error('Error enviando email de pedido:', error.message);
    }
}

// Cambio de estado del pedido (en español)
async function sendStatusUpdate(order, oldStatus, newStatus) {
    try {
        const messages = {
            processing: 'estamos preparando tu pedido',
            shipped: 'tu pedido va en camino',
            delivered: 'tu pedido fue entregado',
            cancelled: 'tu pedido fue cancelado'
        };
        if (!messages[newStatus]) return;

        const settings = await getSettings();
        const name = settings.business_name;

        await send({
            from: `"${name}" <${process.env.EMAIL_USER}>`,
            to: order.customer_email,
            subject: `Actualización de tu pedido #${order.id} - ${name}`,
            html: layout('Actualización de pedido', `
                <p>Hola ${esc(order.customer_name)},</p>
                <p>Queremos contarte que ${messages[newStatus]}.</p>
                <p><strong>Estado anterior:</strong> ${esc(STATUS_LABELS[oldStatus] || oldStatus)}<br>
                <strong>Estado nuevo:</strong> ${esc(STATUS_LABELS[newStatus] || newStatus)}</p>
                ${newStatus === 'shipped' ? '<p>Por favor asegurate de que alguien esté disponible para recibirlo.</p>' : ''}
                ${newStatus === 'delivered' ? '<p>¡Esperamos que lo disfrutés! Si tenés alguna consulta, escribinos.</p>' : ''}
                ${newStatus === 'cancelled' ? '<p>Si creés que es un error, por favor contactanos.</p>' : ''}
            `, name)
        });
        console.log('Email de actualización enviado a:', order.customer_email);
    } catch (error) {
        console.error('Error enviando email de actualización:', error.message);
    }
}

// Aviso al cliente cuando se confirma su pago (SINPE o contra entrega)
async function sendPaymentConfirmed(order) {
    try {
        const settings = await getSettings();
        const name = settings.business_name;
        await send({
            from: `"${name}" <${process.env.EMAIL_USER}>`,
            to: order.customer_email,
            subject: `Pago confirmado - pedido #${order.id} - ${name}`,
            html: layout('¡Pago confirmado!', `
                <p>Hola ${esc(order.customer_name)},</p>
                <p>Confirmamos el pago de tu pedido <strong>#${esc(order.id)}</strong> por <strong>${money(order.total, order)}</strong>. ¡Gracias!</p>
                <p>Ya estamos trabajando en tu pedido. Podés seguirlo con tu número de pedido y tu correo.</p>
            `, name)
        });
        console.log('Email de pago confirmado enviado a:', order.customer_email);
    } catch (error) {
        console.error('Error enviando email de pago confirmado:', error.message);
    }
}

// Aviso al cliente cuando se fija el costo de envío de un pedido "por cotizar"
async function sendShippingQuoted(order) {
    try {
        const settings = await getSettings();
        const name = settings.business_name;
        await send({
            from: `"${name}" <${process.env.EMAIL_USER}>`,
            to: order.customer_email,
            subject: `Envío confirmado - pedido #${order.id} - ${name}`,
            html: layout('Costo de envío confirmado', `
                <p>Hola ${esc(order.customer_name)},</p>
                <p>Ya definimos el costo de envío de su pedido <strong>#${esc(order.id)}</strong>.</p>
                ${itemsTable(order)}
                ${deliveryLine(order)}
                ${paymentNote(order, settings)}
            `, name)
        });
        console.log('Email de envío cotizado enviado a:', order.customer_email);
    } catch (error) {
        console.error('Error enviando email de envío cotizado:', error.message);
    }
}

// Mensaje de contacto de la tienda -> correo de la dueña
async function sendContactNotification(nombre, email, mensaje) {
    try {
        const settings = await getSettings();
        await send({
            from: `"Notificaciones ${settings.business_name}" <${process.env.EMAIL_USER}>`,
            to: settings.notify_email,
            subject: `Nuevo mensaje de contacto - ${settings.business_name}`,
            html: layout('Nuevo mensaje de contacto', `
                <table style="width: 100%; border-collapse: collapse;">
                    <tr><td style="padding: 10px; border-bottom: 1px solid #eee; font-weight: bold; width: 30%;">Nombre:</td><td style="padding: 10px; border-bottom: 1px solid #eee;">${esc(nombre)}</td></tr>
                    <tr><td style="padding: 10px; border-bottom: 1px solid #eee; font-weight: bold;">Email:</td><td style="padding: 10px; border-bottom: 1px solid #eee;">${esc(email)}</td></tr>
                    <tr><td style="padding: 10px; font-weight: bold;">Mensaje:</td><td style="padding: 10px;">${esc(mensaje)}</td></tr>
                </table>
            `, settings.business_name)
        });
        console.log('Correo de contacto enviado a la dueña');
    } catch (error) {
        console.error('Error enviando email de contacto:', error.message);
    }
}

// Nuevo suscriptor del newsletter -> correo de la dueña
async function sendNewsletterNotification(email) {
    try {
        const settings = await getSettings();
        await send({
            from: `"Newsletter ${settings.business_name}" <${process.env.EMAIL_USER}>`,
            to: settings.notify_email,
            subject: '¡Nuevo suscriptor al newsletter!',
            html: layout('¡Nuevo suscriptor al newsletter!', `
                <p><strong>Email:</strong> ${esc(email)}<br>
                <strong>Fecha:</strong> ${esc(new Date().toLocaleString('es-CR'))}</p>
            `, settings.business_name)
        });
        console.log('Notificación de newsletter enviada a la dueña');
    } catch (error) {
        console.error('Error enviando email de newsletter:', error.message);
    }
}

module.exports = {
    sendOrderConfirmation,
    sendStatusUpdate,
    sendPaymentConfirmed,
    sendShippingQuoted,
    sendContactNotification,
    sendNewsletterNotification
};
