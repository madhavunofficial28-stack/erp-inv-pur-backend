const express = require('express');
const router = express.Router();
const XLSX = require('xlsx');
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

// Server-side Excel (.xlsx) parser for 0ms UI freeze on Flutter Web
router.post('/parse-excel', (req, res) => {
  try {
    const { fileBase64 } = req.body || {};
    if (!fileBase64) {
      return res
        .status(400)
        .json({ success: false, message: 'Missing fileBase64 payload.' });
    }

    const buffer = Buffer.from(fileBase64, 'base64');
    const workbook = XLSX.read(buffer, { type: 'buffer' });

    const sheets = {};
    for (const sheetName of workbook.SheetNames) {
      const ws = workbook.Sheets[sheetName];
      const rows = XLSX.utils.sheet_to_json(ws, {
        header: 1,
        raw: false,
        defval: '',
      });
      sheets[sheetName] = rows.slice(0, 2000).map((row) =>
        row.slice(0, 260).map((cell) => (cell == null ? '' : String(cell).trim()))
      );
    }

    return res.json({ success: true, sheets });
  } catch (err) {
    console.error('[PARSE_EXCEL] Error:', err);
    return res
      .status(500)
      .json({ success: false, message: err.message || 'Excel parse failed.' });
  }
});

module.exports = router;