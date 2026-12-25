// Cambio de moneda de la tienda: convierte de una sola vez precios, envío fijo y zonas con el tipo de cambio indicado.
// Todo ocurre en una transacción: si algo falla, no se cambia nada.
const db = require('../config/database');
const { isCurrency, getCurrency } = require('./currency');
const { validateShippingConfig } = require('./shipping');

const UPSERT = `INSERT INTO settings (key, value) VALUES ($1, $2)
                ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`;

async function convertCurrency(to, rateInput, options = {}) {
  if (!isCurrency(to)) throw new Error('Moneda no válida.');
  const from = await getCurrency();
  if (from === to) throw new Error('La tienda ya cobra en esa moneda.');

  const rate = Number(String(rateInput ?? '').replace(',', '.'));
  if (!Number.isFinite(rate) || rate < 100 || rate > 2000) {
    throw new Error('Escriba el tipo de cambio (colones por cada dólar), entre 100 y 2000.');
  }

  const toCRC = to === 'CRC';
  // Productos: colones al ₡50 más cercano (mínimo ₡100); dólares con centavos (mínimo $0.50)
  const convPrice = (n) => toCRC
    ? Math.max(Math.round((n * rate) / 50) * 50, 100)
    : Math.max(Math.round((n / rate) * 100) / 100, 0.5);
  // Envíos, mínimos y "gratis desde": el cero se queda en cero
  const convMoney = (n) => (Number(n) === 0 ? 0 : toCRC
    ? Math.max(Math.round((Number(n) * rate) / 50) * 50, 50)
    : Math.round((Number(n) / rate) * 100) / 100);
  const convOpt = (n) => (n === null || n === undefined ? null : convMoney(n));

  const client = await db.connect();
  try {
    await client.query('BEGIN');

    const products = await client.query('SELECT id, price FROM products');
    for (const p of products.rows) {
      await client.query('UPDATE products SET price = $1, updated_at = NOW() WHERE id = $2', [convPrice(Number(p.price)), p.id]);
    }

    // Pedidos ya hechos en la otra moneda (opcional: solo para pedidos de prueba).
    // Lo normal es NO tocarlos: el dashboard ya los convierte solo al sumar.
    let ordersConverted = 0;
    if (options.convertOrders) {
      const conv = (n) => (toCRC ? Math.round(Number(n) * rate) : Math.round((Number(n) / rate) * 100) / 100);
      const orders = await client.query('SELECT id, items, shipping FROM orders WHERE currency <> $1', [to]);
      for (const o of orders.rows) {
        const rawItems = Array.isArray(o.items) ? o.items : JSON.parse(o.items || '[]');
        const items = rawItems.map(it => ({ ...it, price: conv(it.price) }));
        const subtotal = items.reduce((sum, it) => sum + it.price * Number(it.quantity || 0), 0);
        const shipping = conv(o.shipping || 0);
        const rounded = (n) => (toCRC ? Math.round(n) : Math.round(n * 100) / 100);
        await client.query(
          'UPDATE orders SET items = $1, subtotal = $2, shipping = $3, total = $4, currency = $5, updated_at = NOW() WHERE id = $6',
          [JSON.stringify(items), rounded(subtotal), shipping, rounded(subtotal + shipping), to, o.id]
        );
        ordersConverted++;
      }
    }

    const flat = await client.query("SELECT value FROM settings WHERE key = 'shipping_cost'");
    const flatValue = flat.rows[0] ? Number(flat.rows[0].value) : 5;
    await client.query(UPSERT, ['shipping_cost', String(convMoney(flatValue))]);

    const cfgRow = await client.query("SELECT value FROM settings WHERE key = 'shipping_config'");
    if (cfgRow.rows[0] && cfgRow.rows[0].value) {
      const cfg = JSON.parse(cfgRow.rows[0].value);
      cfg.zones = (cfg.zones || []).map(z => ({
        ...z,
        price: convMoney(z.price),
        min_order: convOpt(z.min_order),
        free_from: convOpt(z.free_from)
      }));
      const clean = validateShippingConfig(cfg, to); // si algún monto queda fuera de rango, se cancela todo
      await client.query(UPSERT, ['shipping_config', JSON.stringify(clean)]);
    }

    await client.query(UPSERT, ['currency', to]);
    await client.query(UPSERT, ['crc_rate', String(rate)]);
    await client.query('COMMIT');
    return { currency: to, rate, products: products.rows.length, orders: ordersConverted };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

module.exports = { convertCurrency };
