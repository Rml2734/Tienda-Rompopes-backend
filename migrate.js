// migrate.js - crea las tablas que falten y agrega las columnas nuevas. Se puede correr varias veces sin problema.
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

    -- Estado del pago: 'pending' (falta pagar o confirmar) o 'paid' (pagado)
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS payment_status VARCHAR(20) DEFAULT 'pending';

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
