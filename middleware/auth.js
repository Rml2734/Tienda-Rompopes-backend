// middleware/auth.js
const jwt = require('jsonwebtoken');
const { isTokenRevoked } = require('../services/settings');

const authenticateToken = (req, res, next) => {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1];

  if (!token) {
    return res.status(401).json({ error: 'Token de acceso requerido' });
  }

  jwt.verify(token, process.env.JWT_SECRET, async (err, user) => {
    if (err) {
      return res.status(403).json({ error: 'Token inválido' });
    }
    // Si cambió la contraseña después de emitir este token, la sesión ya no vale
    if (await isTokenRevoked(user)) {
      return res.status(403).json({ error: 'Sesión cerrada, inicia sesión de nuevo' });
    }
    req.user = user;
    next();
  });
};

module.exports = authenticateToken;
