const express = require('express');
const router = express.Router();
const ctrl = require('./purchase.controller');

router.get('/state', ctrl.getState);

router.post('/vendors', ctrl.saveVendor);
router.delete('/vendors/:id', ctrl.deleteVendor);

router.post('/queue', ctrl.addToQueue);
router.delete('/queue/:id', ctrl.removeFromQueue);

router.post('/orders', ctrl.saveOrder);
router.patch('/orders/:id/approve', ctrl.approveOrder);
router.post('/orders/:id/inventory-reject', ctrl.rejectOrderByInventory);
router.post('/orders/:id/receive', ctrl.receiveOrderIntoInventory);

router.post('/rejections', ctrl.saveRejection);

module.exports = router;