// Envíos por zona: la dueña define zonas con precio, lugares que cubre y opciones de retiro o cotización.
// Si no hay zonas configuradas, se cobra el costo de envío fijo de Configuración (como antes).
const db = require('../config/database');
const { LIMITS, getCurrency, fmt, roundFor } = require('./currency');

const defaultConfig = () => ({
  zones: [],
  pickup: { enabled: false, label: 'Retiro en local (gratis)' },
  other: { enabled: true, message: 'Le cotizamos el envío por correo o WhatsApp antes de preparar su pedido.' }
});

// Quita tildes y mayúsculas para comparar nombres ("San José" = "san jose")
const norm = (s) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();

const money = (v, label, max, currency) => {
  if (v === null || v === undefined || String(v).trim() === '') return null;
  const n = Number(String(v).replace(',', '.'));
  if (!Number.isFinite(n) || n < 0 || n > max) throw new Error(`${label} debe ser un número entre 0 y ${max}.`);
  return roundFor(n, currency);
};

// Valida lo que llega del panel y devuelve la configuración limpia (o lanza Error con mensaje para mostrar)
function validateShippingConfig(input, currency = 'USD') {
  const cfg = defaultConfig();
  const L = LIMITS[currency];
  const body = input || {};

  const zones = Array.isArray(body.zones) ? body.zones : [];
  if (zones.length > 12) throw new Error('Máximo 12 zonas.');
  const seenNames = new Set();
  const seenPlaces = new Map();

  cfg.zones = zones.map((z, i) => {
    const name = String(z && z.name ? z.name : '').trim();
    if (name.length < 1 || name.length > 60) throw new Error(`La zona ${i + 1} necesita un nombre (máximo 60 caracteres).`);
    if (seenNames.has(norm(name))) throw new Error(`Hay dos zonas con el nombre "${name}".`);
    seenNames.add(norm(name));

    const price = money(z.price, `El precio de la zona "${name}"`, L.shipping, currency);
    if (price === null) throw new Error(`Falta el precio de la zona "${name}".`);

    let places = z.places;
    if (typeof places === 'string') places = places.split(/[\n,;]/);
    if (!Array.isArray(places)) places = [];
    places = places.map(p => String(p).trim()).filter(Boolean);
    if (places.length === 0) throw new Error(`La zona "${name}" necesita al menos un lugar.`);
    if (places.length > 80) throw new Error(`La zona "${name}" tiene demasiados lugares (máximo 80).`);
    const unique = [];
    for (const p of places) {
      if (p.length > 60) throw new Error(`El lugar "${p.slice(0, 20)}..." es muy largo (máximo 60 caracteres).`);
      const key = norm(p);
      if (seenPlaces.has(key) && seenPlaces.get(key) !== name) {
        throw new Error(`"${p}" está en dos zonas ("${seenPlaces.get(key)}" y "${name}"). Dejalo solo en una.`);
      }
      if (!seenPlaces.has(key)) { seenPlaces.set(key, name); unique.push(p); }
    }

    return {
      name,
      price,
      places: unique,
      min_order: money(z.min_order, `El pedido mínimo de la zona "${name}"`, L.big, currency),
      free_from: money(z.free_from, `El envío gratis desde de la zona "${name}"`, L.big, currency)
    };
  });

  const pickup = body.pickup || {};
  cfg.pickup = {
    enabled: pickup.enabled === true,
    label: String(pickup.label ?? cfg.pickup.label).trim().slice(0, 80) || cfg.pickup.label
  };
  const other = body.other || {};
  cfg.other = {
    enabled: other.enabled !== false,
    message: String(other.message ?? cfg.other.message).trim().slice(0, 200) || cfg.other.message
  };
  return cfg;
}

async function getShippingConfig() {
  try {
    const r = await db.query("SELECT value FROM settings WHERE key = 'shipping_config'");
    if (r.rows[0] && r.rows[0].value) return validateShippingConfig(JSON.parse(r.rows[0].value), await getCurrency());
  } catch (error) {
    console.error('No se pudo leer la configuración de envíos, se usa el envío fijo:', error.message);
  }
  return defaultConfig();
}

async function saveShippingConfig(input) {
  const cfg = validateShippingConfig(input, await getCurrency());
  await db.query(
    `INSERT INTO settings (key, value) VALUES ($1, $2)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
    ['shipping_config', JSON.stringify(cfg)]
  );
  return cfg;
}

// Decide cuánto se cobra de envío según lo que eligió el cliente. Lanza { message, status } si no es válido.
function resolveDelivery(cfg, delivery, subtotalCents, makeError, currency = 'USD') {
  const d = delivery && typeof delivery === 'object' ? delivery : {};
  const type = String(d.type || '');

  if (type === 'pickup') {
    if (!cfg.pickup.enabled) throw makeError('El retiro en local no está disponible.');
    return { type: 'pickup', zone: '', place: cfg.pickup.label, shippingCents: 0, pending: false };
  }
  if (type === 'quote') {
    if (!cfg.other.enabled) throw makeError('Esa opción de entrega no está disponible.');
    return { type: 'quote', zone: '', place: String(d.place || '').trim().slice(0, 100), shippingCents: 0, pending: true };
  }
  if (type === 'zone') {
    const wanted = norm(d.place);
    for (const zone of cfg.zones) {
      const place = zone.places.find(p => norm(p) === wanted);
      if (!place) continue;
      if (zone.min_order !== null && subtotalCents < Math.round(zone.min_order * 100)) {
        throw makeError(`El pedido mínimo para entregar en ${place} es ${fmt(zone.min_order, currency)}.`);
      }
      const free = zone.free_from !== null && subtotalCents >= Math.round(zone.free_from * 100);
      return { type: 'zone', zone: zone.name, place, shippingCents: free ? 0 : Math.round(zone.price * 100), pending: false };
    }
  }
  throw makeError('Seleccione dónde entregamos su pedido.');
}

module.exports = { defaultConfig, validateShippingConfig, getShippingConfig, saveShippingConfig, resolveDelivery, norm };
