// Precios oficiales de los productos. El backend SIEMPRE usa estos precios,
// nunca los que manda el navegador. Si cambias un precio en la tienda, cámbialo aquí también.
const PRODUCTS = {
  'Rompope Tradicional': 12.99,
  'Crema de Higos': 15.99,
  'Crema de Caramelo': 18.99,
  'Crema de Moka': 14.99,
  'Crema de Chocolate': 14.99,
  'Crema de mani': 14.99,
  'Rompope de Coco': 12.99
};

const SHIPPING = 5.00;

// Valida los items del carrito y calcula los totales con los precios del servidor.
// Devuelve { items, subtotal, shipping, total, totalCents } o lanza Error con mensaje para el cliente.
function priceOrder(rawItems) {
  if (!Array.isArray(rawItems) || rawItems.length === 0 || rawItems.length > 30) {
    throw new Error('El carrito está vacío o es inválido.');
  }
  let subtotalCents = 0;
  const items = rawItems.map(it => {
    const name = String((it && it.name) || '');
    const quantity = Number(it && it.quantity);
    if (!Object.prototype.hasOwnProperty.call(PRODUCTS, name)) {
      throw new Error('Producto no válido en el carrito.');
    }
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 50) {
      throw new Error('Cantidad no válida en el carrito.');
    }
    const priceCents = Math.round(PRODUCTS[name] * 100);
    subtotalCents += priceCents * quantity;
    return { name, price: PRODUCTS[name], quantity };
  });
  const shippingCents = Math.round(SHIPPING * 100);
  const totalCents = subtotalCents + shippingCents;
  return {
    items,
    subtotal: subtotalCents / 100,
    shipping: shippingCents / 100,
    total: totalCents / 100,
    totalCents
  };
}

module.exports = { PRODUCTS, SHIPPING, priceOrder };
