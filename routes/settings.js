// Datos públicos que necesita la tienda (nunca incluye el correo de pedidos ni nada privado)
const express = require('express');
const router = express.Router();
const { getSettings, enabledMethods } = require('../services/settings');
const { getShippingConfig } = require('../services/shipping');

router.get('/public', async (req, res) => {
  try {
    const s = await getSettings();
    const shipping = await getShippingConfig();
    res.set('Cache-Control', 'no-store');
    res.json({
      business_name: s.business_name,
      sinpe_number: s.sinpe_number,
      sinpe_name: s.sinpe_name,
      whatsapp: s.whatsapp,
      legal_name: s.legal_name,
      legal_id: s.legal_id,
      address: s.address,
      public_email: s.public_email,
      currency: s.currency,
      shipping_cost: Number(s.shipping_cost),
      shipping: {
        mode: shipping.zones.length > 0 ? 'zones' : 'flat',
        zones: shipping.zones,
        pickup: shipping.pickup,
        other: shipping.other
      },
      site_description: s.site_description,
      contact_address: s.contact_address,
      contact_phone: s.contact_phone,
      contact_schedule: s.contact_schedule,
      facebook_url: s.facebook_url,
      instagram_url: s.instagram_url,
      crc_rate: Number(s.crc_rate) || null,
      payment_methods: enabledMethods(s),
      demo_mode: process.env.DEMO_MODE === 'true'
    });
  } catch (error) {
    console.error('Error en settings públicos:', error.message);
    res.status(500).json({ error: 'Error interno del servidor' });
  }
});

module.exports = router;
