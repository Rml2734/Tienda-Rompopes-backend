// Términos y Condiciones y Política de Privacidad: texto público y edición desde el panel
const express = require('express');
const router = express.Router();
const db = require('../config/database');
const authenticateToken = require('../middleware/auth');
const defaults = require('../services/legalDefaults');

const isSlug = (slug) => Object.prototype.hasOwnProperty.call(defaults, slug);

// Texto vigente: el guardado desde el panel o, si no hay, el original
async function currentDocument(slug) {
    const base = defaults[slug];
    try {
        const r = await db.query('SELECT body, updated_at FROM legal_documents WHERE slug = $1', [slug]);
        if (r.rows[0]) {
            return { slug, title: base.title, body: r.rows[0].body, updated_at: r.rows[0].updated_at, is_custom: true };
        }
    } catch (error) {
        console.error('No se pudo leer legal_documents, se usa el texto original:', error.message);
    }
    return { slug, title: base.title, body: base.body, updated_at: null, updated_text: base.updated, is_custom: false };
}

// ---------- Público (lo muestran las páginas de la tienda) ----------
router.get('/:slug', async (req, res) => {
    const { slug } = req.params;
    if (!isSlug(slug)) return res.status(404).json({ error: 'Documento no encontrado' });
    res.set('Cache-Control', 'no-cache');
    res.json(await currentDocument(slug));
});

// ---------- Administración (solo con token) ----------
router.get('/admin/:slug', authenticateToken, async (req, res) => {
    const { slug } = req.params;
    if (!isSlug(slug)) return res.status(404).json({ error: 'Documento no encontrado' });
    res.json(await currentDocument(slug));
});

router.put('/admin/:slug', authenticateToken, async (req, res) => {
    try {
        const { slug } = req.params;
        if (!isSlug(slug)) return res.status(404).json({ error: 'Documento no encontrado' });
        const body = String((req.body && req.body.body) ?? '').replace(/\r\n/g, '\n').trim();
        if (body.length < 100) {
            return res.status(400).json({ error: 'El texto es muy corto (mínimo 100 caracteres). Si querés volver al original usá "Restaurar texto original".' });
        }
        if (body.length > 60000) {
            return res.status(400).json({ error: 'El texto es demasiado largo (máximo 60000 caracteres).' });
        }
        await db.query(
            `INSERT INTO legal_documents (slug, body) VALUES ($1, $2)
             ON CONFLICT (slug) DO UPDATE SET body = EXCLUDED.body, updated_at = NOW()`,
            [slug, body]
        );
        res.json(await currentDocument(slug));
    } catch (error) {
        console.error('Error guardando documento legal:', error.message);
        res.status(500).json({ error: 'No se pudo guardar el documento.' });
    }
});

// Volver al texto original
router.delete('/admin/:slug', authenticateToken, async (req, res) => {
    try {
        const { slug } = req.params;
        if (!isSlug(slug)) return res.status(404).json({ error: 'Documento no encontrado' });
        await db.query('DELETE FROM legal_documents WHERE slug = $1', [slug]);
        res.json(await currentDocument(slug));
    } catch (error) {
        console.error('Error restaurando documento legal:', error.message);
        res.status(500).json({ error: 'No se pudo restaurar el documento.' });
    }
});

module.exports = router;
