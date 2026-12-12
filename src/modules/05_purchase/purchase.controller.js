const purchaseService = require('./purchase.service');

exports.getState = async (req, res, next) => {
  try {
    const data = await purchaseService.getState(req.companyId);
    res.json({ success: true, ...data });
  } catch (err) {
    next(err);
  }
};

exports.saveVendor = async (req, res, next) => {
  try {
    const result = await purchaseService.saveVendor(req.companyId, req.body);
    res.status(201).json({ success: true, ...result });
  } catch (err) {
    next(err);
  }
};

exports.deleteVendor = async (req, res, next) => {
  try {
    await purchaseService.deleteVendor(req.companyId, req.params.id);
    res.json({ success: true });
  } catch (err) {
    next(err);
  }
};

exports.addToQueue = async (req, res, next) => {
  try {
    await purchaseService.addToQueue(req.companyId, req.body);
    res.status(201).json({ success: true });
  } catch (err) {
    next(err);
  }
};

exports.removeFromQueue = async (req, res, next) => {
  try {
    await purchaseService.removeFromQueue(req.companyId, req.params.id);
    res.json({ success: true });
  } catch (err) {
    next(err);
  }
};

exports.saveOrder = async (req, res, next) => {
  try {
    const result = await purchaseService.saveOrder(req.companyId, req.body);
    res.status(201).json({ success: true, ...result });
  } catch (err) {
    next(err);
  }
};

exports.approveOrder = async (req, res, next) => {
  try {
    await purchaseService.approveOrder(
      req.companyId,
      req.params.id,
      req.body?.expected_arrival_date
    );
    res.json({ success: true });
  } catch (err) {
    next(err);
  }
};

exports.rejectOrderByInventory = async (req, res, next) => {
  try {
    await purchaseService.rejectOrderByInventory(
      req.companyId,
      req.params.id,
      req.body || {}
    );
    res.json({ success: true });
  } catch (err) {
    next(err);
  }
};

exports.receiveOrderIntoInventory = async (req, res, next) => {
  try {
    const result = await purchaseService.receiveOrderIntoInventory(
      req.companyId,
      req.params.id,
      req.body?.received_by
    );
    res.json({ success: true, ...result });
  } catch (err) {
    next(err);
  }
};

exports.saveRejection = async (req, res, next) => {
  try {
    await purchaseService.saveRejection(req.companyId, req.body || {});
    res.status(201).json({ success: true });
  } catch (err) {
    next(err);
  }
};