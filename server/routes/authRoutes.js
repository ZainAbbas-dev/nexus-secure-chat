const express = require('express');
const { register, login, changePassword } = require('../controllers/authController');
const { createPasswordReset } = require('../controllers/passwordReset');
const router = express.Router();
const { requestReset, completeReset } = createPasswordReset();

router.post('/register', register);
router.post('/login', login);
router.post('/forgot-password', requestReset);
router.post('/reset-password', completeReset);

// Add the new PUT route
router.put('/change-password', changePassword);

module.exports = router;