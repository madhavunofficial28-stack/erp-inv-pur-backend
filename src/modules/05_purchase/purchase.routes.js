const express = require('express');
const router = express.Router();
const ctrl = require('./purchase.controller');
const mailCtrl = require('./purchase.mail.controller');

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

router.get('/rfq/mail-template', mailCtrl.getRfqMailTemplate);
router.post('/rfq/mail-template', mailCtrl.saveRfqMailTemplate);
router.post('/rfq/send-email', mailCtrl.sendRfqEmail);

router.get('/final-order/mail-template', mailCtrl.getFinalOrderMailTemplate);
router.post('/final-order/mail-template', mailCtrl.saveFinalOrderMailTemplate);
router.post('/final-order/send-email', mailCtrl.sendFinalOrderEmail);

module.exports = router;