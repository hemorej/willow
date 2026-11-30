const express = require('express');
const noiseController = require('../controllers/noiseController');

const router = express.Router();

router.get('/api/noises', noiseController.list);
router.get('/api/noises/:id/audio', noiseController.audio);

module.exports = router;
