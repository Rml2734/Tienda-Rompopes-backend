const express = require('express');
const cors = require('cors');
const dotenv = require('dotenv');
const db = require('./config/database');

// Importar rutas
const orderRoutes = require('./routes/orders');
const adminRoutes = require('./routes/admin');
const reviewRoutes = require('./routes/reviews');
const contactRoutes = require('./routes/contact'); 
const settingsRoutes = require('./routes/settings');
const productsRoutes = require('./routes/products');
const legalRoutes = require('./routes/legal');
const path = require('path');
const rateLimit = require('./middleware/rateLimit');

dotenv.config();

const app = express();
const PORT = process.env.PORT || 3001;

// Configuración de CORS para permitir múltiples orígenes
// En tu archivo index.js del backend
const allowedOrigins = [
  'http://localhost:5173',
  'http://127.0.0.1:3000',
  'http://localhost:3000',
  'http://localhost:5174',
  'http://localhost:4000',
  'http://localhost:4001',
  'https://tienda-rompopes-production.up.railway.app',
  'https://tienda-rompopes-admin-production.up.railway.app'
];

// Origenes extra (ej. los subdominios de MARK-1) desde la variable ALLOWED_ORIGINS del .env, separados por coma
(process.env.ALLOWED_ORIGINS || '')
  .split(',')
  .map(o => o.trim())
  .filter(Boolean)
  .forEach(o => allowedOrigins.push(o));

const corsOptions = {
  
  origin: function (origin, callback) {
    // Permitir solicitudes sin origen (como apps móviles o Postman)
    if (!origin) return callback(null, true);
    
    if (allowedOrigins.indexOf(origin) !== -1) {
      callback(null, true);
    } else {
      callback(new Error('No permitido por CORS'));
    }
  },
  methods: ['GET', 'POST', 'PUT', 'DELETE'],
  credentials: true
};

app.use(cors(corsOptions));

app.set('trust proxy', 1); // detrás de Caddy/Cloudflare
// Las fotos de productos llegan como data URL: se permite un cuerpo mayor solo en esa ruta (antes del límite general)
app.use('/api/products/admin/image', express.json({ limit: '4mb' }));
app.use(express.json({ limit: '100kb' }));

// Límites de intentos
app.use('/api/admin/login', rateLimit({ max: 8, windowMs: 15 * 60 * 1000 }));
app.use('/api/admin/change-password', rateLimit({ max: 6, windowMs: 15 * 60 * 1000 }));
app.use('/api/orders/track', rateLimit({ max: 20, windowMs: 10 * 60 * 1000 }));
app.use('/api/reviews', rateLimit({ max: 15, windowMs: 10 * 60 * 1000 }));
app.use('/api/contact', rateLimit({ max: 10, windowMs: 10 * 60 * 1000 }));
app.use('/api/products/admin/image', rateLimit({ max: 40, windowMs: 10 * 60 * 1000 }));

// Middleware de logging
app.use((req, res, next) => {
  console.log(`${new Date().toISOString()} - ${req.method} ${req.path}`);
  next();
});

// Rutas
app.use('/api/orders', orderRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/settings', settingsRoutes);
app.use('/api/products', productsRoutes);
app.use('/api/legal', legalRoutes);

// Fotos de productos subidas desde el panel (nombres aleatorios, no se pueden ejecutar)
app.use('/uploads', express.static(process.env.UPLOADS_DIR || path.join(__dirname, 'uploads'), {
  maxAge: '30d',
  immutable: true,
  setHeaders: (res) => { res.setHeader('X-Content-Type-Options', 'nosniff'); }
}));
app.use('/api/reviews', reviewRoutes); 
app.use('/api/contact', contactRoutes);

// Ruta de prueba
app.get('/api/health', (req, res) => {
  res.json({ message: 'Servidor funcionando correctamente' });
});

// Conexión a la base de datos
db.connect()
  .then(() => {
    console.log('Conectado a PostgreSQL');
    app.listen(PORT, () => {
      console.log(`Servidor corriendo en puerto ${PORT}`);
    });
  })
  .catch(err => {
    console.error('Error conectando a la base de datos:', err);
  });