const express = require('express');
const router = express.Router();
const db = require('../config/database');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken'); 
const path = require('path');
const { getSettings, saveSettings, getAdminHash, setAdminHash, isTokenRevoked } = require('../services/settings');
const { getShippingConfig, saveShippingConfig } = require('../services/shipping');
const { convertCurrency } = require('../services/currencyConversion');
const { AMOUNT_NOW_SQL, reportParams } = require('../services/currency');

// Cargar variables de entorno para usar la contraseña segura
//require('dotenv').config({ path: path.join(__dirname, '../../.env') });  //descomentar para uso local
const jwtSecret = process.env.JWT_SECRET; // <-- NUEVO: Obtenemos la clave secreta

// Middleware para verificar autenticación con JWT
const authenticateAdmin = (req, res, next) => {

  
     // Para desarrollo, siempre permitir acceso
    //next();


    // Obtenemos el token del header de la solicitud
    const authHeader = req.headers['authorization'];
    const token = authHeader && authHeader.split(' ')[1]; // El formato es "Bearer TOKEN"

    if (token == null) {
        return res.status(401).json({ error: 'No autorizado: Token no proporcionado' });
    }

    // Verificamos el token
    jwt.verify(token, jwtSecret, async (err, user) => {
        if (err) {
            return res.status(403).json({ error: 'No autorizado: Token inválido' });
        }
        if (await isTokenRevoked(user)) {
            return res.status(403).json({ error: 'Sesión cerrada, inicia sesión de nuevo' });
        }
        req.user = user;
        next();
    });
};

// NUEVO ENDPOINT PARA EL LOGIN DE ADMINISTRADOR
router.post('/login', async (req, res) => {
    try {
        const { password } = req.body || {};
        if (typeof password !== 'string' || password.length === 0 || password.length > 200) {
            return res.status(401).json({ success: false, message: 'Contraseña incorrecta' });
        }

        // La contraseña vigente es la guardada en la base de datos (si ya la cambió) o la del .env
        const hash = await getAdminHash();
        const match = hash ? await bcrypt.compare(password, hash) : false;

        if (match) {
            const user = { id: 1, role: 'admin' };
            const accessToken = jwt.sign(user, jwtSecret, { expiresIn: '1h' });
            res.status(200).json({ success: true, message: 'Login exitoso', token: accessToken });
        } else {
            res.status(401).json({ success: false, message: 'Contraseña incorrecta' });
        }
    } catch (error) {
        console.error('Error en el login del administrador:', error.message);
        res.status(500).json({ error: 'Error del servidor' });
    }
});

// Configuración del negocio (correo de pedidos, SINPE, WhatsApp...)
router.get('/settings', authenticateAdmin, async (req, res) => {
    try {
        res.json(await getSettings());
    } catch (error) {
        console.error('Error leyendo configuración:', error.message);
        res.status(500).json({ error: 'Error interno del servidor' });
    }
});

router.put('/settings', authenticateAdmin, async (req, res) => {
    try {
        const saved = await saveSettings(req.body || {});
        res.json({ message: 'Configuración guardada', settings: saved });
    } catch (error) {
        // Los mensajes de validación son para mostrar; 400 (no 401/403) para no cerrar la sesión
        console.error('Configuración rechazada:', error.message);
        res.status(400).json({ error: error.message || 'No se pudo guardar la configuración.' });
    }
});

// Cambiar la moneda de la tienda (dólares / colones) convirtiendo todos los precios
router.post('/currency', authenticateAdmin, async (req, res) => {
    try {
        const { currency, rate, convert_orders } = req.body || {};
        const result = await convertCurrency(currency, rate, { convertOrders: convert_orders === true });
        res.json({ message: 'Moneda cambiada', ...result });
    } catch (error) {
        console.error('Cambio de moneda rechazado:', error.message);
        res.status(400).json({ error: error.message || 'No se pudo cambiar la moneda.' });
    }
});

// Zonas de envío, retiro en local y "otros lugares"
router.get('/shipping', authenticateAdmin, async (req, res) => {
    try {
        res.json(await getShippingConfig());
    } catch (error) {
        console.error('Error leyendo envíos:', error.message);
        res.status(500).json({ error: 'Error interno del servidor' });
    }
});

router.put('/shipping', authenticateAdmin, async (req, res) => {
    try {
        const saved = await saveShippingConfig(req.body || {});
        res.json({ message: 'Envíos guardados', shipping: saved });
    } catch (error) {
        console.error('Envíos rechazados:', error.message);
        res.status(400).json({ error: error.message || 'No se pudo guardar la configuración de envíos.' });
    }
});

// Cambiar la contraseña del administrador
router.post('/change-password', authenticateAdmin, async (req, res) => {
    try {
        const { currentPassword, newPassword } = req.body || {};
        if (typeof currentPassword !== 'string' || typeof newPassword !== 'string') {
            return res.status(400).json({ error: 'Faltan datos.' });
        }
        if (newPassword.length < 10 || newPassword.length > 72) {
            return res.status(400).json({ error: 'La contraseña nueva debe tener entre 10 y 72 caracteres.' });
        }
        if (!/[A-Za-z]/.test(newPassword) || !/\d/.test(newPassword)) {
            return res.status(400).json({ error: 'La contraseña nueva debe tener letras y números.' });
        }
        if (newPassword === currentPassword) {
            return res.status(400).json({ error: 'La contraseña nueva debe ser diferente de la actual.' });
        }

        const hash = await getAdminHash();
        const ok = hash ? await bcrypt.compare(currentPassword, hash) : false;
        if (!ok) {
            // 400 y no 401: el panel interpretaría un 401 como sesión vencida
            return res.status(400).json({ error: 'La contraseña actual no es correcta.' });
        }

        await setAdminHash(await bcrypt.hash(newPassword, 10));
        res.json({ message: 'Contraseña cambiada. Inicia sesión de nuevo.' });
    } catch (error) {
        console.error('Error cambiando contraseña:', error.message);
        res.status(500).json({ error: 'Error interno del servidor' });
    }
});


// Rutas protegidas - Ahora todas usarán el middleware
router.get('/orders', authenticateAdmin, async (req, res) => {
    try {
        const result = await db.query(
            'SELECT * FROM orders ORDER BY created_at DESC'
        );
        res.json(result.rows);
    } catch (error) {
        console.error('Error obteniendo pedidos:', error);
        res.status(500).json({ error: 'Error interno del servidor' });
    }
});

// Actualizar estado de un pedido
router.put('/orders/:id/status', authenticateAdmin, async (req, res) => {
    try {
        const { id } = req.params;
        const { status } = req.body;

        const validStatuses = ['pending', 'processing', 'shipped', 'delivered', 'cancelled'];

        if (!validStatuses.includes(status)) {
            return res.status(400).json({ error: 'Estado no válido' });
        }

        const result = await db.query(
            'UPDATE orders SET status = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2 RETURNING *',
            [status, id]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({ error: 'Pedido no encontrado' });
        }

        res.json({ message: 'Estado actualizado', order: result.rows[0] });
    } catch (error) {
        console.error('Error actualizando estado:', error);
        res.status(500).json({ error: 'Error interno del servidor' });
    }
});

// Obtener estadísticas
router.get('/stats', authenticateAdmin, async (req, res) => {
    try {
        const totalOrdersResult = await db.query('SELECT COUNT(*) FROM orders');
        const totalSalesResult = await db.query(
            'SELECT SUM(total) FROM orders WHERE status != $1',
            ['cancelled']
        );
        const ordersByStatusResult = await db.query(
            'SELECT status, COUNT(*) FROM orders GROUP BY status'
        );
        const topProductsResult = await db.query(`
      SELECT 
        (item->>'name') as product_name,
        SUM(CAST(item->>'quantity' AS INTEGER)) as total_quantity
      FROM orders, jsonb_array_elements(items) as item
      GROUP BY product_name
      ORDER BY total_quantity DESC
      LIMIT 5
    `);

        res.json({
            totalOrders: parseInt(totalOrdersResult.rows[0].count),
            totalSales: parseFloat(totalSalesResult.rows[0].sum || 0),
            ordersByStatus: ordersByStatusResult.rows,
            topProducts: topProductsResult.rows
        });
    } catch (error) {
        console.error('Error obteniendo estadísticas:', error);
        res.status(500).json({ error: 'Error interno del servidor' });
    }
});

// Obtener todos los productos
router.get('/products', authenticateAdmin, async (req, res) => {
    try {
        console.log('Solicitud de productos recibida');

        const result = await db.query(`
      SELECT 
        DISTINCT (item->>'name') as name,
        (item->>'price')::numeric as price,
        SUM(CAST(item->>'quantity' AS INTEGER)) OVER (PARTITION BY (item->>'name')) as sold_count,
        100 as stock
      FROM orders, jsonb_array_elements(items) as item
      ORDER BY name
    `);

        console.log('Productos encontrados:', result.rows.length);
        res.json(result.rows);
    } catch (error) {
        console.error('Error obteniendo productos:', error);
        res.status(500).json({ error: 'Error interno del servidor' });
    }
});

// Obtener todos los clientes
router.get('/customers', authenticateAdmin, async (req, res) => {
    try {
        console.log('Solicitud de clientes recibida');

        const result = await db.query(`
      SELECT 
        customer_email as email,
        customer_name as name,
        customer_phone as phone,
        COUNT(*) as order_count,
        COALESCE(SUM(${AMOUNT_NOW_SQL}) FILTER (WHERE status <> 'cancelled'), 0) as total_spent
      FROM orders
      GROUP BY customer_email, customer_name, customer_phone
      ORDER BY total_spent DESC
    `, await reportParams());

        console.log('Clientes encontrados:', result.rows.length);
        res.json(result.rows);
    } catch (error) {
        console.error('Error obteniendo clientes:', error);
        res.status(500).json({ error: 'Error interno del servidor' });
    }
});

module.exports = router;