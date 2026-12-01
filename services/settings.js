// Configuración del negocio guardada en la base de datos (tabla "settings").
// Así la dueña puede cambiar correo, SINPE, WhatsApp y contraseña desde el panel, sin tocar el servidor.
const db = require('../config/database');

const defaults = () => ({
  business_name: 'Rompopes Don Nino',
  notify_email: process.env.OWNER_EMAIL || process.env.EMAIL_USER || '',
  sinpe_number: '',
  sinpe_name: '',
  whatsapp: '',
  crc_rate: '',
  legal_name: '',
  legal_id: '',
  address: '',
  public_email: ''
});

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Cada validador devuelve el valor limpio o lanza Error con un mensaje para mostrar en el panel
const validators = {
  business_name: (v) => {
    v = String(v ?? '').trim();
    if (v.length < 1 || v.length > 80) throw new Error('El nombre del negocio debe tener entre 1 y 80 caracteres.');
    return v;
  },
  notify_email: (v) => {
    v = String(v ?? '').trim();
    if (v.length > 150 || !EMAIL_RE.test(v)) throw new Error('El correo para pedidos no es válido.');
    return v;
  },
  sinpe_number: (v) => {
    v = String(v ?? '').replace(/[\s-]/g, '');
    if (v === '') return '';
    if (!/^\d{8}$/.test(v)) throw new Error('El número de SINPE Móvil debe tener 8 dígitos.');
    return v;
  },
  sinpe_name: (v) => {
    v = String(v ?? '').trim();
    if (v.length > 80) throw new Error('El nombre de SINPE es muy largo (máximo 80 caracteres).');
    return v;
  },
  whatsapp: (v) => {
    v = String(v ?? '').replace(/[\s+()-]/g, '');
    if (v === '') return '';
    if (/^\d{8}$/.test(v)) v = '506' + v; // número de Costa Rica sin código de país
    if (!/^\d{10,15}$/.test(v)) throw new Error('El WhatsApp debe ser un número de 8 dígitos (Costa Rica) o con código de país.');
    return v;
  },
  legal_name: (v) => {
    v = String(v ?? '').trim();
    if (v.length > 120) throw new Error('El nombre o razón social es muy largo (máximo 120 caracteres).');
    return v;
  },
  legal_id: (v) => {
    v = String(v ?? '').trim();
    if (v.length > 30) throw new Error('La cédula es muy larga (máximo 30 caracteres).');
    return v;
  },
  address: (v) => {
    v = String(v ?? '').trim();
    if (v.length > 200) throw new Error('La dirección es muy larga (máximo 200 caracteres).');
    return v;
  },
  public_email: (v) => {
    v = String(v ?? '').trim();
    if (v === '') return '';
    if (v.length > 150 || !EMAIL_RE.test(v)) throw new Error('El correo de contacto público no es válido.');
    return v;
  },
  crc_rate: (v) => {
    v = String(v ?? '').trim().replace(',', '.');
    if (v === '') return '';
    const n = Number(v);
    if (!Number.isFinite(n) || n < 100 || n > 2000) throw new Error('El tipo de cambio debe ser un número entre 100 y 2000 colones por dólar.');
    return String(n);
  }
};

async function getSettings() {
  const base = defaults();
  try {
    const result = await db.query('SELECT key, value FROM settings');
    for (const row of result.rows) {
      if (Object.prototype.hasOwnProperty.call(base, row.key)) base[row.key] = row.value;
    }
  } catch (error) {
    // Si la tabla aún no existe (falta correr migrate.js), se usan los valores por defecto
    console.error('No se pudo leer settings, se usan valores por defecto:', error.message);
  }
  return base;
}

// Valida y guarda solo las claves conocidas. Lanza Error si alguna es inválida (no guarda nada).
async function saveSettings(input) {
  const clean = {};
  for (const key of Object.keys(defaults())) {
    if (input && Object.prototype.hasOwnProperty.call(input, key)) clean[key] = validators[key](input[key]);
  }
  for (const [key, value] of Object.entries(clean)) {
    await upsert(key, value);
  }
  return getSettings();
}

async function upsert(key, value) {
  await db.query(
    `INSERT INTO settings (key, value) VALUES ($1, $2)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
    [key, value]
  );
}

// Métodos de pago disponibles: lo define el servidor (PAYMENT_METHODS) y se ajusta a lo que esté configurado
function enabledMethods(settings) {
  const wanted = (process.env.PAYMENT_METHODS || 'cash,sinpe').split(',').map(s => s.trim());
  return ['sinpe', 'cash', 'credit-card'].filter(m => {
    if (!wanted.includes(m)) return false;
    if (m === 'sinpe') return Boolean(settings.sinpe_number); // sin número configurado, no se ofrece
    if (m === 'credit-card') return Boolean(process.env.STRIPE_SECRET_KEY);
    return true;
  });
}

// Contraseña del admin: la de la base de datos si ya la cambió; si no, la del .env
async function getAdminHash() {
  try {
    const r = await db.query("SELECT value FROM settings WHERE key = 'admin_password_hash'");
    if (r.rows[0] && r.rows[0].value) return r.rows[0].value;
  } catch (error) {
    console.error('No se pudo leer la contraseña guardada, se usa la del .env:', error.message);
  }
  return process.env.ADMIN_PASSWORD || '';
}

// Guarda la contraseña nueva y revoca todas las sesiones anteriores
async function setAdminHash(hash) {
  await upsert('admin_password_hash', hash);
  await upsert('tokens_valid_after', String(Math.floor(Date.now() / 1000)));
}

// ¿Este token se emitió antes del último cambio de contraseña?
async function isTokenRevoked(payload) {
  try {
    const r = await db.query("SELECT value FROM settings WHERE key = 'tokens_valid_after'");
    if (!r.rows[0]) return false;
    return Number(payload.iat) <= Number(r.rows[0].value);
  } catch (error) {
    return false; // si falla la lectura, no se bloquea al administrador
  }
}

module.exports = { getSettings, saveSettings, enabledMethods, getAdminHash, setAdminHash, isTokenRevoked };
