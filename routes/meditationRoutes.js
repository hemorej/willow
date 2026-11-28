const express = require('express');
const meditationController = require('../controllers/meditationController');
const { validateCsrf } = require('../middleware/csrf');
const { meditationLimiter } = require('../middleware/rateLimit');

const router = express.Router();

router.post('/api/meditations', validateCsrf, meditationLimiter, meditationController.start);
router.get('/api/meditations/:id', meditationController.status);
router.get('/api/meditations/:id/audio', meditationController.audio);
router.delete('/api/meditations/:id', validateCsrf, meditationController.stop);

module.exports = router;
