const express = require('express');
const router = express.Router();
const ctrl = require('./inventory.controller');

router.get('/catalogue', ctrl.getCatalogue);
router.get('/ledger', ctrl.getLedger);

// Warehouses & Bins
router.post('/warehouses', ctrl.addWarehouse);
router.put('/warehouses/:id', ctrl.updateWarehouse);
router.delete('/warehouses/:id', ctrl.deleteWarehouse);
router.post('/warehouses/:id/bins', ctrl.addBinsToWarehouse);
router.put('/warehouses/:id/bins/rename', ctrl.renameBin);
router.delete('/bins/:binId', ctrl.deleteBin);

// Categories & Sub-Categories
router.post('/categories', ctrl.addCategory);
router.put('/categories/:id', ctrl.updateCategory);
router.delete('/categories/:name', ctrl.deleteCategory);
router.post('/sub-categories', ctrl.addSubCategory);
router.put('/sub-categories/rename', ctrl.renameSubCategory);
router.delete('/sub-categories', ctrl.deleteSubCategory);

// Products & Stock Operations
router.post('/products', ctrl.saveProduct);
router.post('/grn-inward', ctrl.receiveStockGrn);
router.post('/material-issue', ctrl.issueMaterialOutward);
router.post('/stock-adjustment', ctrl.recordAdjustment);
router.post('/project-return', ctrl.recordProjectReturn);

// Product Requests (Inventory -> Purchase)
router.post('/product-requests', ctrl.saveProductRequest);
router.patch('/product-requests/:id/status', ctrl.updateProductRequestStatus);

// Stock Approval Workflow
router.post('/stock-requests', ctrl.saveStockRequest);
router.post('/stock-requests/:id/approve', ctrl.approveStockRequest);
router.post('/stock-requests/:id/reject', ctrl.rejectStockRequest);
router.post('/stock-requests/:id/forward', ctrl.forwardMaterialRequestToPurchase);

// Projects & Project Excel Import
router.post('/projects', ctrl.saveProject);
router.patch('/projects/:id/status', ctrl.updateProjectStatus);
router.post('/projects/logs', ctrl.saveProjectLog);
router.post('/projects/import-excel', ctrl.importProjectsExcel);

// Inventory Excel Import & Parser
router.post('/import-excel', ctrl.importInventoryExcel);
router.post('/parse-excel', ctrl.parseExcel);
router.post('/bulk-sync', ctrl.bulkSync);

module.exports = router;