const authenticateToken = require('../middleware/auth');
const { priceOrder, reserveStock, releaseStock, adjustStockByItems, OrderError } = require('../config/catalog');
const express = require('express');
const router = express.Router();
const db = require('../config/database');

// Importar el servicio de email
const { sendOrderConfirmation, sendStatusUpdate, sendPaymentConfirmed, sendShippingQuoted } = require('../services/emailService');
const { getSettings, enabledMethods } = require('../services/settings');
const { LIMITS, getCurrency, AMOUNT_NOW_SQL, reportParams } = require('../services/currency');

// =========================================================================
// AGREGAR ESTO para la integración con Stripe
// Importa la librería de Stripe y usa tu clave secreta
// REEMPLAZA 'TU_CLAVE_SECRETA_DE_STRIPE' con la clave secreta que obtuviste de Stripe (sk_test_...)
 // Stripe solo se inicializa si se usa (en producción de la tienda real no hay tarjetas)
let stripeClient = null;
const getStripe = () => {
    if (!stripeClient) stripeClient = require('stripe')(process.env.STRIPE_SECRET_KEY);
    return stripeClient;
};
 
// Nueva ruta para crear la intención de pago
router.post('/create-payment-intent', async (req, res) => {
    try {
        if (!enabledMethods(await getSettings()).includes('credit-card')) {
            return res.status(400).json({ error: 'El pago con tarjeta no está disponible.' });
        }
        // El monto lo calcula el servidor con los precios oficiales; se ignora cualquier monto del navegador
        const priced = await priceOrder(req.body.items, req.body.delivery);
        if (priced.delivery.pending) {
            return res.status(400).json({ error: 'Para pagar con tarjeta primero necesitamos cotizar el envío. Elija otro método de pago.' });
        }

        const paymentIntent = await getStripe().paymentIntents.create({
            amount: priced.totalCents,
            currency: 'usd',
            automatic_payment_methods: { enabled: true },
        });

        res.status(200).json({ clientSecret: paymentIntent.client_secret });
    } catch (error) {
        if (error.isOrderError) {
            return res.status(error.status).json({ error: error.message });
        }
        console.error('Error al crear la intención de pago:', error.message);
        res.status(500).json({ error: 'Error al crear la intención de pago.' });
    }
});

// Crear un pedido (público: lo usa la tienda al comprar)
router.post('/', async (req, res) => {
    try {
        const b = req.body || {};
        const clean = (v, max) => String(v ?? '').trim().slice(0, max);

        const customer_name = clean(b.customer_name, 100);
        const customer_email = clean(b.customer_email, 150);
        const customer_phone = clean(b.customer_phone, 30);
        const customer_address = clean(b.customer_address, 200);
        const customer_city = clean(b.customer_city, 80);
        const customer_postal_code = clean(b.customer_postal_code, 20);
        const payment_method = clean(b.payment_method, 30);
        const payment_intent_id = b.payment_intent_id ? clean(b.payment_intent_id, 100) : null;

        if (!customer_name || !customer_address || !/^\S+@\S+\.\S+$/.test(customer_email)) {
            return res.status(400).json({ error: 'Faltan campos obligatorios o el correo no es válido' });
        }
        const enabled = enabledMethods(await getSettings());
        if (!enabled.includes(payment_method)) {
            return res.status(400).json({ error: 'Ese método de pago no está disponible.' });
        }

        // Venta de bebidas con alcohol: se exige confirmar la mayoría de edad y aceptar los términos
        if (b.is_adult !== true || b.accepted_terms !== true) {
            return res.status(400).json({ error: 'Debe confirmar que es mayor de 18 años y aceptar los Términos y la Política de Privacidad.' });
        }

        // Totales calculados por el servidor (se ignoran subtotal/total/precios del navegador)
        const priced = await priceOrder(b.items, b.delivery);
        if (priced.delivery.pending && payment_method === 'credit-card') {
            return res.status(400).json({ error: 'Para pagar con tarjeta primero necesitamos cotizar el envío. Elija otro método de pago.' });
        }

        if (payment_method === 'credit-card') {
            if (!payment_intent_id) {
                return res.status(400).json({ error: 'Falta el ID de la intención de pago.' });
            }
            const paymentIntent = await getStripe().paymentIntents.retrieve(payment_intent_id);
            if (paymentIntent.status !== 'succeeded') {
                return res.status(400).json({ error: 'El pago no fue exitoso.' });
            }
            if (paymentIntent.amount !== priced.totalCents) {
                return res.status(400).json({ error: 'El monto pagado no coincide con el pedido.' });
            }
            // Un pago solo puede usarse para un pedido
            const used = await db.query('SELECT 1 FROM orders WHERE payment_intent_id = $1', [payment_intent_id]);
            if (used.rows.length > 0) {
                return res.status(400).json({ error: 'Este pago ya fue usado en otro pedido.' });
            }
        }

        // Descontar el stock (si falla, no se crea el pedido)
        let reserved;
        try {
            reserved = await reserveStock(priced.lines);
        } catch (stockError) {
            if (stockError.isOrderError && payment_method === 'credit-card') {
                stockError.message += ' Tu pago con tarjeta ya se realizó: contactanos para el reembolso.';
            }
            throw stockError;
        }

        let result;
        try {
            result = await db.query(
            `INSERT INTO orders (
                customer_name, customer_email, customer_phone, customer_address,
                customer_city, customer_postal_code, items, subtotal, shipping, total, payment_method, payment_intent_id, payment_status, terms_accepted_at,
                delivery_type, delivery_zone, delivery_place, shipping_pending, currency
            ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, NOW(), $14, $15, $16, $17, $18)
            RETURNING *`,
            [customer_name, customer_email, customer_phone, customer_address, customer_city,
             customer_postal_code, JSON.stringify(priced.items), priced.subtotal, priced.shipping,
             priced.total, payment_method, payment_intent_id,
             payment_method === 'credit-card' ? 'paid' : 'pending',
             priced.delivery.type, priced.delivery.zone, priced.delivery.place, priced.delivery.pending, priced.currency]
            );
        } catch (insertError) {
            await releaseStock(reserved); // no se creó el pedido: se devuelve el stock
            throw insertError;
        }
        const newOrder = result.rows[0];

        try {
            await sendOrderConfirmation(newOrder);
        } catch (emailError) {
            console.error('Error enviando email de confirmación:', emailError.message);
        }

        // Solo se devuelve lo que la tienda necesita para mostrar la confirmación
        res.status(201).json({
            message: 'Pedido creado exitosamente',
            order: { id: newOrder.id, total: priced.total, payment_method, payment_status: newOrder.payment_status, shipping_pending: priced.delivery.pending, delivery_type: priced.delivery.type, currency: priced.currency }
        });
    } catch (error) {
        if (error.isOrderError) {
            return res.status(error.status).json({ error: error.message });
        }
        console.error('Error creando pedido:', error.message);
        res.status(500).json({ error: 'Error interno del servidor' });
    }
});

// Seguimiento de pedido para clientes (público): exige número de pedido Y correo, y los compara en el servidor
router.post('/track', async (req, res) => {
    try {
        const id = Number(req.body && req.body.id);
        const email = String((req.body && req.body.email) || '').trim();
        if (!Number.isInteger(id) || id < 1 || !email) {
            return res.status(400).json({ error: 'Escribe el número de pedido y el correo con el que compraste.' });
        }
        const result = await db.query(
            `SELECT id, created_at, status, total, payment_method, payment_status, customer_name,
                    customer_address, customer_city, customer_phone, items, shipping_pending, delivery_type, delivery_place, currency
             FROM orders WHERE id = $1 AND lower(customer_email) = lower($2)`,
            [id, email]
        );
        if (result.rows.length === 0) {
            return res.status(404).json({ error: 'Pedido no encontrado. Verifica el número y el correo.' });
        }
        res.json(result.rows[0]);
    } catch (error) {
        console.error('Error en seguimiento:', error.message);
        res.status(500).json({ error: 'Error interno del servidor' });
    }
});

router.get('/stats', authenticateToken, async (req, res) => {
    try {
        // Los ingresos suman TODOS los pedidos (sin cancelar) expresados en la moneda actual de la tienda:
        // los hechos en la otra moneda se convierten con el tipo de cambio vigente. Los pedidos no se modifican.
        const statsQuery = `
            SELECT 
                COUNT(*) as total_orders,
                COALESCE(SUM(${AMOUNT_NOW_SQL}) FILTER (WHERE status <> 'cancelled'), 0) as total_revenue,
                COALESCE(AVG(${AMOUNT_NOW_SQL}) FILTER (WHERE status <> 'cancelled'), 0) as average_order_value,
                COUNT(*) FILTER (WHERE currency <> $1) as other_currency_orders,
                COUNT(*) FILTER (WHERE currency <> $1 AND $2::numeric IS NULL) as unconverted_orders,
                SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) as pending_orders,
                SUM(CASE WHEN status = 'processing' THEN 1 ELSE 0 END) as processing_orders,
                SUM(CASE WHEN status = 'shipped' THEN 1 ELSE 0 END) as shipped_orders,
                SUM(CASE WHEN status = 'delivered' THEN 1 ELSE 0 END) as delivered_orders,
                SUM(CASE WHEN status = 'cancelled' THEN 1 ELSE 0 END) as cancelled_orders
            FROM orders
        `;
        
        const params = await reportParams();
        const result = await db.query(statsQuery, params);
        res.json({ ...result.rows[0], exchange_rate: params[1] });
    } catch (error) {
        console.error('Error fetching stats:', error);
        res.status(500).json({ error: 'Error al obtener estadísticas' });
    }
});

router.get('/top-products', authenticateToken, async (req, res) => {
    try {
        const topProductsQuery = `
            WITH product_counts AS (
                SELECT 
                    (item->>'name') as product_name,
                    SUM(CAST(item->>'quantity' AS INTEGER)) as total_sold
                FROM orders, jsonb_array_elements(items) as item
                GROUP BY product_name
                ORDER BY total_sold DESC
                LIMIT 5
            )
            SELECT * FROM product_counts
        `;
        
        const result = await db.query(topProductsQuery);
        res.json(result.rows);
    } catch (error) {
        console.error('Error fetching top products:', error);
        res.status(500).json({ error: 'Error al obtener productos más vendidos' });
    }
});

// Nueva ruta para obtener las ventas semanales (código a agregar)
// Nueva ruta para obtener las ventas semanales (versión mejorada)
// En tu archivo orders.js, modifica el endpoint /weekly-sales
router.get('/weekly-sales', authenticateToken, async (req, res) => {
    try {
        const weekOffset = parseInt(req.query.week_offset) || 0;
        
        const query = `
            WITH dates AS (
                SELECT generate_series(
                    CURRENT_DATE - INTERVAL '6 days' - INTERVAL '${weekOffset} weeks', 
                    CURRENT_DATE - INTERVAL '${weekOffset} weeks', 
                    '1 day'::interval
                ) as date
            ),
            daily_sales AS (
                SELECT
                    DATE(created_at) as order_date,
                    SUM(${AMOUNT_NOW_SQL}) as sales
                FROM orders
                WHERE status <> 'cancelled' AND DATE(created_at) BETWEEN 
                    (CURRENT_DATE - INTERVAL '6 days' - INTERVAL '${weekOffset} weeks') 
                    AND (CURRENT_DATE - INTERVAL '${weekOffset} weeks')
                GROUP BY DATE(created_at)
            )
            SELECT
                TO_CHAR(dates.date, 'Dy') as day,
                TO_CHAR(dates.date, 'DD Mon') as date_label,
                COALESCE(daily_sales.sales, 0) as sales
            FROM dates
            LEFT JOIN daily_sales ON dates.date = daily_sales.order_date
            ORDER BY dates.date;
        `;
        
        const result = await db.query(query, await reportParams());
        
        // Convertir días a español
        const dayMap = {
            'Mon': 'Lun', 'Tue': 'Mar', 'Wed': 'Mié', 
            'Thu': 'Jue', 'Fri': 'Vie', 'Sat': 'Sáb', 'Sun': 'Dom'
        };
        
        const formattedResults = result.rows.map(row => ({
            day: `${dayMap[row.day] || row.day} ${row.date_label}`,
            sales: parseFloat(row.sales) || 0
        }));
        
        console.log("Datos de ventas semanales procesados para offset:", weekOffset);
        res.json(formattedResults);
    } catch (err) {
        console.error('Error fetching weekly sales:', err);
        res.status(500).json({ message: "Error fetching weekly sales" });
    }
});

// Nuevo endpoint para obtener las ventas diarias de todo el año
router.get('/yearly-sales', authenticateToken, async (req, res) => {
    try {
        const query = `
            WITH all_dates AS (
                SELECT generate_series(
                    date_trunc('year', CURRENT_DATE),
                    date_trunc('year', CURRENT_DATE) + INTERVAL '1 year' - INTERVAL '1 day',
                    '1 day'::interval
                ) as date
            ),
            daily_sales AS (
                SELECT
                    DATE(created_at) as order_date,
                    SUM(${AMOUNT_NOW_SQL}) as sales
                FROM orders
                WHERE status <> 'cancelled' AND EXTRACT(YEAR FROM created_at) = EXTRACT(YEAR FROM CURRENT_DATE)
                GROUP BY DATE(created_at)
            )
            SELECT
                TO_CHAR(all_dates.date, 'YYYY-MM-DD') as date,
                COALESCE(daily_sales.sales, 0) as sales
            FROM all_dates
            LEFT JOIN daily_sales ON all_dates.date = daily_sales.order_date
            ORDER BY all_dates.date;
        `;
        
        const result = await db.query(query, await reportParams());
        const formattedResults = result.rows.map(row => ({
            date: row.date,
            sales: parseFloat(row.sales) || 0
        }));

        console.log("Datos de ventas anuales procesados.");
        res.json(formattedResults);
    } catch (err) {
        console.error('Error fetching yearly sales:', err);
        res.status(500).json({ message: "Error fetching yearly sales" });
    }
});


router.get('/', authenticateToken, async (req, res) => {
    try {
        const { page = 1, limit = 10, status } = req.query;
        const offset = (page - 1) * limit;
        
        let whereClause = '';
        let queryParams = [];
        
        if (status) {
            whereClause = 'WHERE status = $1';
            queryParams.push(status);
        }
        
        const ordersQuery = `
            SELECT * FROM orders 
            ${whereClause}
            ORDER BY created_at DESC 
            LIMIT ${limit} OFFSET ${offset}
        `;
        
        const countQuery = `
            SELECT COUNT(*) FROM orders 
            ${whereClause}
        `;
        
        const ordersResult = await db.query(
            queryParams.length > 0 ? ordersQuery : ordersQuery, 
            queryParams.length > 0 ? queryParams : null
        );
        
        const countResult = await db.query(
            queryParams.length > 0 ? countQuery : countQuery, 
            queryParams.length > 0 ? queryParams : null
        );
        
        const totalOrders = parseInt(countResult.rows[0].count);
        const totalPages = Math.ceil(totalOrders / limit);
        
        res.json({
            orders: ordersResult.rows,
            pagination: {
                currentPage: parseInt(page),
                totalPages,
                hasPrev: page > 1,
                hasNext: page < totalPages
            }
        });
    } catch (error) {
        console.error('Error obteniendo pedidos:', error);
        res.status(500).json({ error: 'Error interno del servidor' });
    }
});

router.get('/:id', authenticateToken, async (req, res) => {
    try {
        const { id } = req.params;
        const result = await db.query('SELECT * FROM orders WHERE id = $1', [id]);
        
        if (result.rows.length === 0) {
            return res.status(404).json({ error: 'Pedido no encontrado' });
        }
        
        res.json(result.rows[0]);
    } catch (error) {
        console.error('Error obteniendo pedido:', error);
        res.status(500).json({ error: 'Error interno del servidor' });
    }
});

router.put('/:id/status', authenticateToken, async (req, res) => {
    try {
        const { id } = req.params;
        const { status } = req.body;
        
        const validStatuses = ['pending', 'processing', 'shipped', 'delivered', 'cancelled'];
        if (!validStatuses.includes(status)) {
            return res.status(400).json({ error: 'Estado no válido' });
        }
        
        const oldStatusResult = await db.query('SELECT status FROM orders WHERE id = $1', [id]);
        if (oldStatusResult.rows.length === 0) {
            return res.status(404).json({ error: 'Pedido no encontrado' });
        }
        
        const oldStatus = oldStatusResult.rows[0].status;
        
        const result = await db.query(
            'UPDATE orders SET status = $1, updated_at = NOW() WHERE id = $2 RETURNING *',
            [status, id]
        );
        
        if (result.rows.length === 0) {
            return res.status(404).json({ error: 'Pedido no encontrado' });
        }
        
        const updatedOrder = result.rows[0];

        // Al cancelar se devuelve el stock; si se reactiva un pedido cancelado, se vuelve a descontar
        try {
            if (status === 'cancelled' && oldStatus !== 'cancelled') {
                await adjustStockByItems(updatedOrder.items, 1);
            } else if (oldStatus === 'cancelled' && status !== 'cancelled') {
                await adjustStockByItems(updatedOrder.items, -1);
            }
        } catch (stockError) {
            console.error('Error ajustando stock:', stockError.message);
        }

        try {
            await sendStatusUpdate(updatedOrder, oldStatus, status);
        } catch (emailError) {
            console.error('Error enviando email de actualización:', emailError.message);
        }
        
        res.json(updatedOrder);
    } catch (error) {
        console.error('Error actualizando estado del pedido:', error);
        res.status(500).json({ error: 'Error interno del servidor' });
    }
});

// Confirmar (o desmarcar) el pago de un pedido: SINPE o contra entrega (solo administrador)
router.put('/:id/payment-status', authenticateToken, async (req, res) => {
    try {
        const id = Number(req.params.id);
        const { payment_status } = req.body || {};
        if (!Number.isInteger(id) || !['pending', 'paid'].includes(payment_status)) {
            return res.status(400).json({ error: 'Estado de pago no válido' });
        }

        const before = await db.query('SELECT payment_status FROM orders WHERE id = $1', [id]);
        if (before.rows.length === 0) {
            return res.status(404).json({ error: 'Pedido no encontrado' });
        }

        const result = await db.query(
            'UPDATE orders SET payment_status = $1, updated_at = NOW() WHERE id = $2 RETURNING *',
            [payment_status, id]
        );
        const updated = result.rows[0];

        // Solo se avisa al cliente cuando el pago pasa de pendiente a confirmado
        if (payment_status === 'paid' && before.rows[0].payment_status !== 'paid') {
            try {
                await sendPaymentConfirmed(updated);
            } catch (emailError) {
                console.error('Error enviando aviso de pago confirmado:', emailError.message);
            }
        }
        res.json(updated);
    } catch (error) {
        console.error('Error actualizando pago:', error.message);
        res.status(500).json({ error: 'Error interno del servidor' });
    }
});

// Fijar el costo de envío de un pedido "por cotizar" (solo administrador)
router.put('/:id/shipping', authenticateToken, async (req, res) => {
    try {
        const id = Number(req.params.id);
        const amount = Number(String((req.body && req.body.amount) ?? '').replace(',', '.'));
        if (!Number.isInteger(id) || !Number.isFinite(amount) || amount < 0) {
            return res.status(400).json({ error: 'Escriba un costo de envío válido.' });
        }

        const found = await db.query('SELECT id, subtotal, shipping_pending, currency FROM orders WHERE id = $1', [id]);
        if (found.rows.length === 0) return res.status(404).json({ error: 'Pedido no encontrado' });
        const maxShipping = LIMITS[found.rows[0].currency || 'USD'].shipping;
        if (amount > maxShipping) {
            return res.status(400).json({ error: `El costo de envío debe ser un número entre 0 y ${maxShipping}.` });
        }
        if (!found.rows[0].shipping_pending) {
            return res.status(400).json({ error: 'Este pedido ya tiene el envío definido.' });
        }

        const shipping = found.rows[0].currency === 'CRC' ? Math.round(amount) : Math.round(amount * 100) / 100;
        const total = Math.round((Number(found.rows[0].subtotal) + shipping) * 100) / 100;
        const result = await db.query(
            'UPDATE orders SET shipping = $1, total = $2, shipping_pending = FALSE, updated_at = NOW() WHERE id = $3 RETURNING *',
            [shipping, total, id]
        );
        const updated = result.rows[0];

        try {
            await sendShippingQuoted(updated);
        } catch (emailError) {
            console.error('Error enviando aviso de envío cotizado:', emailError.message);
        }
        res.json(updated);
    } catch (error) {
        console.error('Error fijando el envío:', error.message);
        res.status(500).json({ error: 'Error interno del servidor' });
    }
});

module.exports = router;
