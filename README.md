# Tienda Rompopes · Backend

API REST de la tienda de rompopes **Don Nino**: pedidos, pagos con Stripe, reseñas, contacto y panel de administración.

## Tecnologías
Node.js 20 · Express 5 · PostgreSQL (`pg`) · JWT + bcrypt · Stripe · Nodemailer

## Estructura del proyecto (3 repositorios)
| Repositorio | Qué es |
|---|---|
| [Tienda-Rompopes](https://github.com/Rml2734/Tienda-Rompopes) | Tienda para los clientes |
| [Tienda-Rompopes-Admin](https://github.com/Rml2734/Tienda-Rompopes-Admin) | Panel de administración |
| **Tienda-Rompopes-backend** (este) | API y base de datos |

## Instalación
```bash
npm install
cp .env.example .env     # completa los valores
npm run migrate          # crea las tablas y agrega las columnas nuevas (se puede repetir)
npm run dev              # desarrollo (puerto 3001)
npm start                # producción
```

## Variables de entorno
Ver `.env.example`. Las claves **nunca** se suben a Git (`.env` está en `.gitignore`).

Para generar el hash de la contraseña del admin:
```bash
node hash.js   # escribe tu contraseña dentro del archivo, copia el hash a ADMIN_PASSWORD y borra la contraseña del archivo
```

## Endpoints principales
**Públicos**
- `POST /api/orders` crear pedido (el servidor calcula los precios)
- `POST /api/orders/create-payment-intent` iniciar pago con Stripe
- `POST /api/orders/track` seguimiento (número de pedido + correo)
- `GET /api/products` productos activos (precio, foto, si están agotados)
- `GET /api/settings/public` métodos de pago disponibles y datos de SINPE/WhatsApp para la tienda
- `GET/POST /api/reviews`, `POST /api/contact`, `POST /api/contact/newsletter`
- `GET /api/health`

**Solo admin** (header `Authorization: Bearer <token>`)
- `POST /api/admin/login` (público, devuelve el token)
- `GET /api/orders`, `/api/orders/:id`, `/stats`, `/top-products`, `/weekly-sales`, `/yearly-sales`
- `PUT /api/orders/:id/status` (envía correo al cliente)
- `PUT /api/orders/:id/payment-status` confirmar el pago de un pedido (SINPE / contra entrega)
- `GET/POST /api/products/admin`, `PUT/DELETE /api/products/admin/:id` gestión de productos (precio, stock, visible)
- `POST /api/products/admin/image` subir foto de producto (JPG/PNG/WebP, máximo 2 MB)
- `GET/PUT /api/admin/settings` correo de pedidos, SINPE, WhatsApp, tipo de cambio
- `POST /api/admin/change-password` cambiar la contraseña (cierra las demás sesiones)
- `GET /api/admin/products`, `/api/admin/customers`

## Productos y stock
Los productos viven en la tabla `products` (se editan desde el panel). El servidor siempre cobra con el precio de esa tabla. Si un producto tiene stock, baja con cada pedido, se devuelve al cancelarlo y se marca "agotado" al llegar a 0. Las fotos se guardan en `UPLOADS_DIR` con nombres aleatorios y se verifica su contenido real.

## Pagos
La tienda ofrece los métodos de la variable `PAYMENT_METHODS` (`sinpe`, `cash`, `credit-card`). SINPE solo aparece si hay un número configurado en el panel. La tarjeta (Stripe) solo aparece si está en `PAYMENT_METHODS` y hay `STRIPE_SECRET_KEY`: se usa en la versión de demostración con claves de prueba.

## Seguridad
- Precios y totales calculados en el servidor (`config/catalog.js`); el navegador no decide cuánto se cobra.
- Rutas de administración protegidas con JWT (expira en 1 hora).
- Límite de intentos en login, seguimiento, reseñas y contacto.
- CORS limitado a los dominios de `ALLOWED_ORIGINS`.
