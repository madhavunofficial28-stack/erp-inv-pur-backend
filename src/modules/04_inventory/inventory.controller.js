const inventoryService = require('./inventory.service');

exports.getCatalogue = async (req, res, next) => {
  try {
    const data = await inventoryService.getCatalogue(req.companyId);
    res.json({ success: true, ...data });
  } catch (err) { next(err); }
};

exports.getLedger = async (req, res, next) => {
  try {
    const ledger = await inventoryService.getLedger(req.companyId);
    res.json({ success: true, ledger });
  } catch (err) { next(err); }
};

exports.addWarehouse = async (req, res, next) => {
  try {
    const result = await inventoryService.addWarehouse(req.companyId, req.body);
    res.status(201).json({ success: true, ...result });
  } catch (err) { next(err); }
};

exports.updateWarehouse = async (req, res, next) => {
  try {
    const result = await inventoryService.updateWarehouse(req.companyId, req.params.id, req.body);
    res.json({ success: true, ...result });
  } catch (err) { next(err); }
};

exports.deleteWarehouse = async (req, res, next) => {
  try {
    await inventoryService.deleteWarehouse(req.companyId, req.params.id);
    res.json({ success: true });
  } catch (err) { next(err); }
};

exports.addBinsToWarehouse = async (req, res, next) => {
  try {
    await inventoryService.addBinsToWarehouse(req.companyId, req.params.id, req.body?.bins || []);
    res.status(201).json({ success: true });
  } catch (err) { next(err); }
};

exports.renameBin = async (req, res, next) => {
  try {
    const result = await inventoryService.renameBin(req.companyId, req.params.id, req.body);
    res.json({ success: true, ...result });
  } catch (err) { next(err); }
};

exports.deleteBin = async (req, res, next) => {
  try {
    await inventoryService.deleteBin(req.companyId, req.params.binId);
    res.json({ success: true });
  } catch (err) { next(err); }
};

exports.addCategory = async (req, res, next) => {
  try {
    await inventoryService.addCategory(req.companyId, req.body);
    res.status(201).json({ success: true });
  } catch (err) { next(err); }
};

exports.updateCategory = async (req, res, next) => {
  try {
    const result = await inventoryService.updateCategory(req.companyId, req.params.id, req.body);
    res.json({ success: true, ...result });
  } catch (err) { next(err); }
};

exports.deleteCategory = async (req, res, next) => {
  try {
    await inventoryService.deleteCategory(req.companyId, req.params.name);
    res.json({ success: true });
  } catch (err) { next(err); }
};

exports.addSubCategory = async (req, res, next) => {
  try {
    await inventoryService.addSubCategory(req.companyId, req.body);
    res.status(201).json({ success: true });
  } catch (err) { next(err); }
};

exports.renameSubCategory = async (req, res, next) => {
  try {
    const result = await inventoryService.renameSubCategory(req.companyId, req.body);
    res.json({ success: true, ...result });
  } catch (err) { next(err); }
};

exports.deleteSubCategory = async (req, res, next) => {
  try {
    await inventoryService.deleteSubCategory(req.companyId, req.body);
    res.json({ success: true });
  } catch (err) { next(err); }
};

exports.saveProduct = async (req, res, next) => {
  try {
    const result = await inventoryService.saveProduct(req.companyId, req.body);
    res.status(201).json({ success: true, ...result });
  } catch (err) { next(err); }
};

exports.receiveStockGrn = async (req, res, next) => {
  try {
    const result = await inventoryService.receiveStockGrn(req.companyId, req.body);
    res.json({ success: true, ...result });
  } catch (err) { next(err); }
};

exports.issueMaterialOutward = async (req, res, next) => {
  try {
    const result = await inventoryService.issueMaterialOutward(req.companyId, req.body);
    res.json({ success: true, ...result });
  } catch (err) { next(err); }
};

exports.recordAdjustment = async (req, res, next) => {
  try {
    const result = await inventoryService.recordAdjustment(req.companyId, req.body);
    res.json({ success: true, ...result });
  } catch (err) { next(err); }
};

exports.recordProjectReturn = async (req, res, next) => {
  try {
    const result = await inventoryService.recordProjectReturn(req.companyId, req.body);
    res.json({ success: true, ...result });
  } catch (err) { next(err); }
};

exports.saveProductRequest = async (req, res, next) => {
  try {
    await inventoryService.saveProductRequest(req.companyId, req.body);
    res.status(201).json({ success: true });
  } catch (err) { next(err); }
};

exports.updateProductRequestStatus = async (req, res, next) => {
  try {
    await inventoryService.updateProductRequestStatus(req.companyId, req.params.id, req.body?.status);
    res.json({ success: true });
  } catch (err) { next(err); }
};

exports.saveStockRequest = async (req, res, next) => {
  try {
    await inventoryService.saveStockRequest(req.companyId, req.body);
    res.status(201).json({ success: true });
  } catch (err) { next(err); }
};

exports.approveStockRequest = async (req, res, next) => {
  try {
    const result = await inventoryService.approveStockRequest(req.companyId, req.params.id, req.body || {});
    res.json({ success: true, ...result });
  } catch (err) { next(err); }
};

exports.rejectStockRequest = async (req, res, next) => {
  try {
    const result = await inventoryService.rejectStockRequest(req.companyId, req.params.id, req.body?.reason);
    res.json({ success: true, ...result });
  } catch (err) { next(err); }
};

exports.forwardMaterialRequestToPurchase = async (req, res, next) => {
  try {
    const result = await inventoryService.forwardMaterialRequestToPurchase(req.companyId, req.params.id, req.body || {});
    res.json({ success: true, ...result });
  } catch (err) { next(err); }
};

exports.saveProject = async (req, res, next) => {
  try {
    await inventoryService.saveProject(req.companyId, req.body);
    res.status(201).json({ success: true });
  } catch (err) { next(err); }
};

exports.updateProjectStatus = async (req, res, next) => {
  try {
    await inventoryService.updateProjectStatus(req.companyId, req.params.id, req.body?.status);
    res.json({ success: true });
  } catch (err) { next(err); }
};

exports.saveProjectLog = async (req, res, next) => {
  try {
    await inventoryService.saveProjectLog(req.companyId, req.body);
    res.status(201).json({ success: true });
  } catch (err) { next(err); }
};

exports.importProjectsExcel = async (req, res, next) => {
  try {
    const result = await inventoryService.importProjectsExcel(req.companyId, req.body || {});
    res.json({ success: true, ...result });
  } catch (err) { next(err); }
};

exports.importInventoryExcel = async (req, res, next) => {
  try {
    const result = await inventoryService.importInventoryExcel(req.companyId, req.body || {});
    res.json({ success: true, ...result });
  } catch (err) { next(err); }
};

exports.parseExcel = (req, res, next) => {
  try {
    const sheets = inventoryService.parseExcel(req.body?.fileBase64);
    res.json({ success: true, sheets });
  } catch (err) { next(err); }
};

exports.bulkSync = async (req, res, next) => {
  try {
    await inventoryService.bulkSync(req.companyId, req.body || {});
    res.json({ success: true });
  } catch (err) { next(err); }
};