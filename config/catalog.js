// Catálogo: los precios y el stock salen de la tabla "products" (se administran desde el panel).
// El servidor SIEMPRE usa estos precios, nunca los que manda el navegador.
const db = require('./database');
const { getSettings } = require('../services/settings');
const { getShippingConfig, resolveDelivery } = require('../services/shipping');
const { getCurrency } = require('../services/currency');

// Costo de envío por defecto si no hay uno configurado en el panel
const SHIPPING = 5.00;

// Error con mensaje seguro para mostrar al cliente y un código HTTP
class OrderError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.isOrderError = true;
    this.status = status;
  }
}

// Valida los items del carrito y calcula los totales con los precios de la base de datos.
// Devuelve { items, lines, subtotal, shipping, total, totalCents } o lanza OrderError.
async function priceOrder(rawItems, delivery) {
  if (!Array.isArray(rawItems) || rawItems.length === 0 || rawItems.length > 30) {
    throw new OrderError('El carrito está vacío o es inválido.');
  }

  // Juntar cantidades si un mismo producto viene repetido
  const wanted = new Map();
  for (const it of rawItems) {
    const name = String((it && it.name) || '');
    const quantity = Number(it && it.quantity);
    if (!name || !Number.isInteger(quantity) || quantity < 1 || quantity > 50) {
      throw new OrderError('Cantidad no válida en el carrito.');
    }
    wanted.set(name, (wanted.get(name) || 0) + quantity);
  }

  const result = await db.query(
    'SELECT id, name, price, stock FROM products WHERE active = TRUE AND name = ANY($1)',
    [[...wanted.keys()]]
  );
  const byName = new Map(result.rows.map(r => [r.name, r]));

  let subtotalCents = 0;
  const items = [];
  const lines = [];
  for (const [name, quantity] of wanted) {
    const product = byName.get(name);
    if (!product) {
      throw new OrderError(`El producto «${name}» ya no está disponible. Actualizá tu carrito.`);
    }
    const tracked = product.stock !== null && product.stock !== undefined;
    if (tracked && product.stock < quantity) {
      throw new OrderError(
        product.stock <= 0
          ? `«${name}» está agotado.`
          : `De «${name}» solo quedan ${product.stock}. Ajustá la cantidad.`,
        409
      );
    }
    const priceCents = Math.round(Number(product.price) * 100);
    subtotalCents += priceCents * quantity;
    items.push({ name, price: priceCents / 100, quantity });
    lines.push({ id: product.id, name, quantity, tracked });
  }

  // Envío: por zona si la dueña configuró zonas; si no, el costo fijo de Configuración
  const currency = await getCurrency();
  const shippingConfig = await getShippingConfig();
  let deliveryInfo;
  if (shippingConfig.zones.length === 0) {
    const configured = Number((await getSettings()).shipping_cost);
    deliveryInfo = {
      type: 'flat', zone: '', place: '', pending: false,
      shippingCents: Math.round((Number.isFinite(configured) && configured >= 0 ? configured : SHIPPING) * 100)
    };
  } else {
    deliveryInfo = resolveDelivery(shippingConfig, delivery, subtotalCents, (msg) => new OrderError(msg), currency);
  }
  const shippingCents = deliveryInfo.shippingCents;
  const totalCents = subtotalCents + shippingCents;
  return {
    items,
    lines,
    subtotal: subtotalCents / 100,
    shipping: shippingCents / 100,
    total: totalCents / 100,
    totalCents,
    currency,
    delivery: deliveryInfo
  };
}

// Descuenta el stock de los productos que lo controlan. Si uno falla, devuelve lo ya descontado.
async function reserveStock(lines) {
  const done = [];
  try {
    for (const l of lines) {
      if (!l.tracked) continue;
      const r = await db.query(
        `UPDATE products SET stock = stock - $2, updated_at = NOW()
         WHERE id = $1 AND stock IS NOT NULL AND stock >= $2 RETURNING id`,
        [l.id, l.quantity]
      );
      if (r.rows.length === 0) {
        throw new OrderError(`«${l.name}» se agotó mientras hacías tu pedido.`, 409);
      }
      done.push(l);
    }
  } catch (error) {
    await releaseStock(done);
    throw error;
  }
  return done;
}

async function releaseStock(lines) {
  for (const l of lines) {
    await db.query(
      'UPDATE products SET stock = stock + $2, updated_at = NOW() WHERE id = $1 AND stock IS NOT NULL',
      [l.id, l.quantity]
    );
  }
}

// Al cancelar un pedido se devuelve el stock (direction = 1); si se "des-cancela" se vuelve a descontar (-1)
async function adjustStockByItems(items, direction) {
  for (const it of items || []) {
    const qty = Number(it.quantity) || 0;
    if (qty <= 0) continue;
    await db.query(
      `UPDATE products SET stock = GREATEST(stock + $2, 0), updated_at = NOW()
       WHERE name = $1 AND stock IS NOT NULL`,
      [it.name, direction * qty]
    );
  }
}

module.exports = { SHIPPING, OrderError, priceOrder, reserveStock, releaseStock, adjustStockByItems };
