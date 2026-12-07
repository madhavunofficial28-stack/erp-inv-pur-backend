const express = require('express');
const router = express.Router();
const ctrl = require('./inventory.controller');

router.get('/catalogue', ctrl.getCatalogue);
router.get('/ledger', ctrl.getLedger);

router.post('/warehouses', ctrl.addWarehouse);
router.delete('/warehouses/:id', ctrl.deleteWarehouse);
router.post('/warehouses/:id/bins', ctrl.addBinsToWarehouse);
router.delete('/bins/:binId', ctrl.deleteBin);

router.post('/categories', ctrl.addCategory);
router.delete('/categories/:name', ctrl.deleteCategory);
router.post('/sub-categories', ctrl.addSubCategory);
router.delete('/sub-categories', ctrl.deleteSubCategory);

router.post('/products', ctrl.saveProduct);
router.post('/grn-inward', ctrl.receiveStockGrn);
router.post('/material-issue', ctrl.issueMaterialOutward);
router.post('/stock-adjustment', ctrl.recordAdjustment);

router.post('/product-requests', ctrl.saveProductRequest);
router.patch('/product-requests/:id/status', ctrl.updateProductRequestStatus);

router.post('/stock-requests', ctrl.saveStockRequest);

router.post('/projects', ctrl.saveProject);
router.post('/projects/logs', ctrl.saveProjectLog);

router.post('/bulk-sync', ctrl.bulkSync);

module.exports = router;