// Productos: lista pública para la tienda y administración (crear, editar, ocultar, borrar, subir foto)
const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const router = express.Router();
const db = require('../config/database');
const authenticateToken = require('../middleware/auth');
const { LIMITS, getCurrency, roundFor } = require('../services/currency');

const UPLOADS_DIR = process.env.UPLOADS_DIR || path.join(__dirname, '..', 'uploads');
const MAX_IMAGE_BYTES = 2 * 1024 * 1024;

// ---------- Lista pública (la usa la tienda) ----------
router.get('/', async (req, res) => {
    try {
        const result = await db.query(
            `SELECT id, name, description, price, image_url, stock,
                    ingredients, allergens, alcohol_percent, volume, storage
             FROM products WHERE active = TRUE ORDER BY sort_order, id`
        );
        res.set('Cache-Control', 'no-cache');
        // No se expone la cantidad exacta de stock, solo si está agotado
        res.json(result.rows.map(p => ({
            id: p.id,
            name: p.name,
            description: p.description,
            price: Number(p.price),
            image_url: p.image_url,
            ingredients: p.ingredients,
            allergens: p.allergens,
            alcohol_percent: p.alcohol_percent === null ? null : Number(p.alcohol_percent),
            volume: p.volume,
            storage: p.storage,
            sold_out: p.stock !== null && p.stock <= 0
        })));
    } catch (error) {
        console.error('Error listando productos:', error.message);
        res.status(500).json({ error: 'Error interno del servidor' });
    }
});

// ---------- Validación ----------
const IMAGE_URL_RE = /^(\/(uploads|images)\/[A-Za-z0-9._-]+|https:\/\/[^\s"'<>]+)$/;

function cleanProduct(body, currency = 'USD') {
    const b = body || {};
    const name = String(b.name ?? '').trim();
    if (name.length < 2 || name.length > 100) throw new Error('El nombre debe tener entre 2 y 100 caracteres.');

    const description = String(b.description ?? '').trim();
    if (description.length > 500) throw new Error('La descripción es muy larga (máximo 500 caracteres).');

    const price = Number(String(b.price ?? '').replace(',', '.'));
    const [minPrice, maxPrice] = LIMITS[currency].price;
    if (!Number.isFinite(price) || price < minPrice || price > maxPrice) {
        throw new Error(`El precio debe ser un número entre ${minPrice} y ${maxPrice}.`);
    }

    let stock = null; // vacío = sin control de stock
    if (b.stock !== null && b.stock !== undefined && String(b.stock).trim() !== '') {
        stock = Number(b.stock);
        if (!Number.isInteger(stock) || stock < 0 || stock > 100000) {
            throw new Error('El stock debe ser un número entero de 0 en adelante (o dejalo vacío para no controlarlo).');
        }
    }

    const image_url = String(b.image_url ?? '').trim();
    if (image_url && (image_url.length > 255 || !IMAGE_URL_RE.test(image_url) || image_url.includes('..'))) {
        throw new Error('La imagen no es válida.');
    }

    // Información del detalle (todo opcional)
    const ingredients = String(b.ingredients ?? '').trim();
    if (ingredients.length > 800) throw new Error('Los ingredientes son muy largos (máximo 800 caracteres).');
    const allergens = String(b.allergens ?? '').trim();
    if (allergens.length > 200) throw new Error('Los alérgenos son muy largos (máximo 200 caracteres).');
    const volume = String(b.volume ?? '').trim();
    if (volume.length > 40) throw new Error('El contenido es muy largo (máximo 40 caracteres, por ejemplo "375 ml").');
    const storage = String(b.storage ?? '').trim();
    if (storage.length > 200) throw new Error('La conservación es muy larga (máximo 200 caracteres).');

    let alcohol_percent = null; // vacío = no se muestra
    if (b.alcohol_percent !== null && b.alcohol_percent !== undefined && String(b.alcohol_percent).trim() !== '') {
        const n = Number(String(b.alcohol_percent).replace(',', '.'));
        if (!Number.isFinite(n) || n < 0 || n > 100) {
            throw new Error('El porcentaje de alcohol debe ser un número entre 0 y 100 (por ejemplo 4 o 4.5).');
        }
        alcohol_percent = Math.round(n * 10) / 10;
    }

    return {
        name,
        description,
        ingredients,
        allergens,
        alcohol_percent,
        volume,
        storage,
        price: roundFor(price, currency),
        stock,
        active: b.active === true || b.active === 'true',
        image_url
    };
}

// Borra del disco una foto subida si ya ningún producto la usa
async function cleanupUploadedImage(url, exceptId = null) {
    try {
        if (!url || !url.startsWith('/uploads/')) return;
        const still = await db.query('SELECT 1 FROM products WHERE image_url = $1 AND id <> $2', [url, exceptId ?? -1]);
        if (still.rows.length > 0) return;
        fs.unlinkSync(path.join(UPLOADS_DIR, path.basename(url)));
    } catch (error) {
        // si el archivo ya no existe no pasa nada
    }
}

// ---------- Administración (solo con token) ----------
router.get('/admin/all', authenticateToken, async (req, res) => {
    try {
        const result = await db.query(
            `SELECT p.id, p.name, p.description, p.price, p.image_url, p.stock, p.active, p.sort_order,
                    p.ingredients, p.allergens, p.alcohol_percent, p.volume, p.storage,
                    COALESCE((
                        SELECT SUM((item->>'quantity')::int)
                        FROM orders o, jsonb_array_elements(o.items) item
                        WHERE item->>'name' = p.name AND o.status <> 'cancelled'
                    ), 0) AS sold_count
             FROM products p ORDER BY p.sort_order, p.id`
        );
        res.json(result.rows.map(p => ({
            ...p,
            price: Number(p.price),
            alcohol_percent: p.alcohol_percent === null ? null : Number(p.alcohol_percent),
            sold_count: Number(p.sold_count)
        })));
    } catch (error) {
        console.error('Error listando productos (admin):', error.message);
        res.status(500).json({ error: 'Error interno del servidor' });
    }
});

router.post('/admin', authenticateToken, async (req, res) => {
    try {
        const p = cleanProduct(req.body, await getCurrency());
        const result = await db.query(
            `INSERT INTO products (name, description, price, image_url, stock, active,
                                   ingredients, allergens, alcohol_percent, volume, storage, sort_order)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, COALESCE((SELECT MAX(sort_order) + 1 FROM products), 0))
             RETURNING *`,
            [p.name, p.description, p.price, p.image_url, p.stock, p.active,
             p.ingredients, p.allergens, p.alcohol_percent, p.volume, p.storage]
        );
        res.status(201).json(result.rows[0]);
    } catch (error) {
        if (error.code === '23505') return res.status(400).json({ error: 'Ya existe un producto con ese nombre.' });
        if (error.code) {
            console.error('Error creando producto:', error.message);
            return res.status(500).json({ error: 'Error interno del servidor' });
        }
        res.status(400).json({ error: error.message }); // mensajes de validación (400, no 401)
    }
});

router.put('/admin/:id', authenticateToken, async (req, res) => {
    try {
        const id = Number(req.params.id);
        if (!Number.isInteger(id)) return res.status(400).json({ error: 'Producto no válido.' });
        const before = await db.query('SELECT * FROM products WHERE id = $1', [id]);
        if (before.rows.length === 0) return res.status(404).json({ error: 'Producto no encontrado.' });

        // Los campos que no vengan en la petición conservan su valor actual
        const p = cleanProduct({ ...before.rows[0], ...req.body }, await getCurrency());

        const result = await db.query(
            `UPDATE products SET name = $1, description = $2, price = $3, image_url = $4, stock = $5, active = $6,
                    ingredients = $7, allergens = $8, alcohol_percent = $9, volume = $10, storage = $11, updated_at = NOW()
             WHERE id = $12 RETURNING *`,
            [p.name, p.description, p.price, p.image_url, p.stock, p.active,
             p.ingredients, p.allergens, p.alcohol_percent, p.volume, p.storage, id]
        );
        if (before.rows[0].image_url !== p.image_url) await cleanupUploadedImage(before.rows[0].image_url, id);
        res.json(result.rows[0]);
    } catch (error) {
        if (error.code === '23505') return res.status(400).json({ error: 'Ya existe un producto con ese nombre.' });
        if (error.code) {
            console.error('Error actualizando producto:', error.message);
            return res.status(500).json({ error: 'Error interno del servidor' });
        }
        res.status(400).json({ error: error.message });
    }
});

router.delete('/admin/:id', authenticateToken, async (req, res) => {
    try {
        const id = Number(req.params.id);
        if (!Number.isInteger(id)) return res.status(400).json({ error: 'Producto no válido.' });
        const result = await db.query('DELETE FROM products WHERE id = $1 RETURNING image_url', [id]);
        if (result.rows.length === 0) return res.status(404).json({ error: 'Producto no encontrado.' });
        await cleanupUploadedImage(result.rows[0].image_url, id);
        res.json({ message: 'Producto eliminado' });
    } catch (error) {
        console.error('Error eliminando producto:', error.message);
        res.status(500).json({ error: 'Error interno del servidor' });
    }
});

// Subir una foto: llega como data URL (JPG, PNG o WebP) y se guarda con un nombre aleatorio
function detectExtension(buf) {
    if (buf.length > 12 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
    if (buf.length > 12 && buf.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
    if (buf.length > 12 && buf.slice(0, 4).toString() === 'RIFF' && buf.slice(8, 12).toString() === 'WEBP') return 'webp';
    return null;
}

router.post('/admin/image', authenticateToken, async (req, res) => {
    try {
        const data = String((req.body && req.body.data) || '');
        const m = data.match(/^data:image\/(?:jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/);
        if (!m) return res.status(400).json({ error: 'Imagen no válida. Usá JPG, PNG o WebP.' });

        const buf = Buffer.from(m[1], 'base64');
        if (buf.length > MAX_IMAGE_BYTES) return res.status(400).json({ error: 'La imagen pesa más de 2 MB.' });
        const ext = detectExtension(buf); // se verifica el contenido real, no lo que diga el navegador
        if (!ext) return res.status(400).json({ error: 'El archivo no es una imagen válida.' });

        fs.mkdirSync(UPLOADS_DIR, { recursive: true });
        const filename = crypto.randomBytes(12).toString('hex') + '.' + ext;
        fs.writeFileSync(path.join(UPLOADS_DIR, filename), buf, { mode: 0o644 });
        res.status(201).json({ url: '/uploads/' + filename });
    } catch (error) {
        console.error('Error subiendo imagen:', error.message);
        res.status(500).json({ error: 'No se pudo guardar la imagen.' });
    }
});

module.exports = router;
