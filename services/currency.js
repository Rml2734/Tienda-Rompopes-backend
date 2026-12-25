// Moneda de la tienda: dólares (USD) o colones (CRC).
// Los precios, el envío y los montos se guardan en la moneda elegida; cada pedido recuerda la suya.
const db = require('../config/database');

const SYMBOLS = { USD: '$', CRC: '₡' };

// Límites razonables para detectar errores de digitación en cada moneda
const LIMITS = {
  USD: { price: [0.5, 100000], shipping: 500, big: 10000 },
  CRC: { price: [100, 10000000], shipping: 250000, big: 5000000 }
};

const isCurrency = (c) => c === 'USD' || c === 'CRC';

async function getCurrency() {
  try {
    const r = await db.query("SELECT value FROM settings WHERE key = 'currency'");
    if (r.rows[0] && isCurrency(r.rows[0].value)) return r.rows[0].value;
  } catch (error) {
    console.error('No se pudo leer la moneda, se usa USD:', error.message);
  }
  return 'USD';
}

// Tipo de cambio vigente (colones por dólar) o null si no está configurado
async function getExchangeRate() {
  try {
    const r = await db.query("SELECT value FROM settings WHERE key = 'crc_rate'");
    const n = r.rows[0] ? Number(r.rows[0].value) : NaN;
    if (Number.isFinite(n) && n >= 100 && n <= 2000) return n;
  } catch (error) {
    console.error('No se pudo leer el tipo de cambio:', error.message);
  }
  return null;
}

// Monto de un pedido expresado en la moneda ACTUAL de la tienda, para los resúmenes del dashboard.
// $1 = moneda actual ('USD' o 'CRC'), $2 = tipo de cambio (colones por dólar) o null.
// Los pedidos ya guardados NO se modifican: solo se convierten al calcular los totales.
const AMOUNT_NOW_SQL = `(CASE
    WHEN currency = $1 THEN total::numeric
    WHEN $2::numeric IS NULL THEN NULL
    WHEN $1 = 'CRC' THEN total::numeric * $2::numeric
    ELSE total::numeric / $2::numeric
  END)`;

async function reportParams() {
  return [await getCurrency(), await getExchangeRate()];
}

// Formato de dinero: $12.99 o ₡6 500 (sin decimales)
function fmt(amount, currency = 'USD') {
  const n = Number(amount || 0);
  if (currency === 'CRC') {
    return '₡' + String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, '\u00A0');
  }
  return '$' + n.toFixed(2);
}

// Redondeo según la moneda: colones enteros, dólares con centavos
const roundFor = (n, currency) => (currency === 'CRC' ? Math.round(n) : Math.round(n * 100) / 100);

module.exports = { SYMBOLS, LIMITS, isCurrency, getCurrency, getExchangeRate, AMOUNT_NOW_SQL, reportParams, fmt, roundFor };
