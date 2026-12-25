// migrate.js - crea las tablas que falten y agrega las columnas nuevas. Se puede correr varias veces sin problema.
// Lee el archivo .env cuando se corre en tu PC (en Docker las variables ya vienen del servidor)
require('dotenv').config();
const { Pool } = require('pg');

const pool = new Pool({
    user: process.env.DB_USER,
    host: process.env.DB_HOST,
    database: process.env.DB_NAME,
    password: process.env.DB_PASSWORD,
    port: process.env.DB_PORT,
});

const createTablesQuery = `
    -- Pedidos
    CREATE TABLE IF NOT EXISTS orders (
        id SERIAL PRIMARY KEY,
        customer_name VARCHAR(255) NOT NULL,
        customer_email VARCHAR(255) NOT NULL,
        customer_phone VARCHAR(50),
        customer_address VARCHAR(255),
        customer_city VARCHAR(100),
        customer_postal_code VARCHAR(20),
        items JSONB NOT NULL,
        subtotal NUMERIC(10, 2),
        shipping NUMERIC(10, 2),
        total NUMERIC(10, 2) NOT NULL,
        payment_method VARCHAR(50) NOT NULL,
        payment_intent_id VARCHAR(255),
        status VARCHAR(50) DEFAULT 'pending',
        created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
    );

    -- Mensajes de contacto
    CREATE TABLE IF NOT EXISTS mensajes_contacto (
        id SERIAL PRIMARY KEY,
        nombre VARCHAR(255) NOT NULL,
        email VARCHAR(255) NOT NULL,
        mensaje TEXT NOT NULL,
        fecha_envio TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
    );

    -- Suscriptores del newsletter
    CREATE TABLE IF NOT EXISTS newsletter_subscribers (
        id SERIAL PRIMARY KEY,
        email VARCHAR(255) UNIQUE NOT NULL,
        subscribed_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
    );

    -- Reseñas
    CREATE TABLE IF NOT EXISTS reseñas (
        id SERIAL PRIMARY KEY,
        nombre VARCHAR(255) NOT NULL,
        texto TEXT NOT NULL,
        calificacion INTEGER NOT NULL,
        imagen VARCHAR(255),
        fecha_creacion TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
    );

    -- Configuración del negocio (correo de pedidos, SINPE, WhatsApp, contraseña del admin...)
    CREATE TABLE IF NOT EXISTS settings (
        key VARCHAR(50) PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
    );

    -- Productos de la tienda (se administran desde el panel)
    CREATE TABLE IF NOT EXISTS products (
        id SERIAL PRIMARY KEY,
        name VARCHAR(100) NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        price NUMERIC(10, 2) NOT NULL CHECK (price > 0),
        image_url VARCHAR(255) NOT NULL DEFAULT '',
        stock INTEGER CHECK (stock >= 0),            -- vacío (NULL) = sin control de stock
        active BOOLEAN NOT NULL DEFAULT TRUE,
        sort_order INTEGER NOT NULL DEFAULT 0,
        created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
    );
    CREATE UNIQUE INDEX IF NOT EXISTS products_name_unique ON products (lower(name));

    -- Solo la primera vez (si la tabla está vacía): los productos que ya tenía la tienda
    INSERT INTO products (name, description, price, image_url, sort_order)
    SELECT v.name, v.description, v.price, v.image_url, v.sort_order
    FROM (VALUES
        ('Rompope Tradicional', '', 12.99::numeric, '/images/RompopeTradicional.jpg', 1),
        ('Crema de Higos',      '', 15.99::numeric, '/images/CremaDeHigos.jpg',        2),
        ('Crema de Caramelo',   '', 18.99::numeric, '/images/CremaDeCaramelo.jpg',     3),
        ('Crema de Moka',       '', 14.99::numeric, '/images/rompopemoka.jpg',         4),
        ('Crema de Chocolate',  '', 14.99::numeric, '/images/rompopemoka.jpg',         5),
        ('Crema de mani',       '', 14.99::numeric, '/images/cremademani.jpg',         6),
        ('Rompope de Coco',     '', 12.99::numeric, '/images/RompopeDeCoco.jpg',       7)
    ) AS v(name, description, price, image_url, sort_order)
    WHERE NOT EXISTS (SELECT 1 FROM products);

    -- Entrega: zona o retiro elegido, y si el envío está por cotizar
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_type VARCHAR(10);
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_zone VARCHAR(100);
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_place VARCHAR(100);
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS shipping_pending BOOLEAN NOT NULL DEFAULT FALSE;

    -- Moneda en que se hizo cada pedido (los anteriores son en dólares)
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS currency VARCHAR(3) NOT NULL DEFAULT 'USD';

    -- Información del producto para el detalle de la tienda (todo opcional)
    ALTER TABLE products ADD COLUMN IF NOT EXISTS ingredients TEXT NOT NULL DEFAULT '';
    ALTER TABLE products ADD COLUMN IF NOT EXISTS allergens TEXT NOT NULL DEFAULT '';
    ALTER TABLE products ADD COLUMN IF NOT EXISTS alcohol_percent NUMERIC(4, 1);
    ALTER TABLE products ADD COLUMN IF NOT EXISTS volume VARCHAR(40) NOT NULL DEFAULT '';
    ALTER TABLE products ADD COLUMN IF NOT EXISTS storage VARCHAR(200) NOT NULL DEFAULT '';

    -- Textos legales editables desde el panel (solo se guarda lo que la dueña modifica)
    CREATE TABLE IF NOT EXISTS legal_documents (
        slug VARCHAR(20) PRIMARY KEY,
        body TEXT NOT NULL,
        updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
    );

    -- Estado del pago: 'pending' (falta pagar o confirmar) o 'paid' (pagado)
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS payment_status VARCHAR(20) DEFAULT 'pending';

    -- Constancia de cuándo el cliente confirmó ser mayor de edad y aceptó los términos
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS terms_accepted_at TIMESTAMP WITH TIME ZONE;

    -- Los pedidos con tarjeta ya estaban pagados
    UPDATE orders SET payment_status = 'paid'
    WHERE payment_method = 'credit-card' AND payment_intent_id IS NOT NULL AND payment_status IS DISTINCT FROM 'paid';
`;

async function runMigrations() {
    try {
        console.log('Iniciando migración de la base de datos...');
        await pool.query(createTablesQuery);
        console.log('✅ Tablas y columnas listas.');
    } catch (error) {
        console.error('❌ Error al ejecutar la migración:', error.message);
        await pool.end();
        process.exit(1);
    }
    await pool.end();
    console.log('Conexión cerrada. ¡Listo!');
}

runMigrations();
