const db = require('../../config/db');

const toSqlDate = (val) => {
  if (!val) return null;
  const d = new Date(val);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString().slice(0, 19).replace('T', ' ');
};

// 1. GET FULL PURCHASE STATE
exports.getState = async (req, res) => {
  try {
    const companyId = req.user?.company_id || 1;
    const [vendors] = await db.query(
      'SELECT * FROM pur_vendors WHERE company_id = ? ORDER BY created_at DESC',
      [companyId]
    );
    const [purchaseOrders] = await db.query(
      'SELECT * FROM pur_orders WHERE company_id = ? ORDER BY created_at DESC',
      [companyId]
    );
    const [purchaseQueue] = await db.query(
      'SELECT * FROM pur_queue WHERE company_id = ? ORDER BY created_at DESC',
      [companyId]
    );
    const [rejections] = await db.query(
      'SELECT * FROM pur_request_rejections WHERE company_id = ?',
      [companyId]
    );

    res.json({
      success: true,
      vendors,
      purchaseOrders,
      purchaseQueue,
      rejections,
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

// 2. VENDORS
exports.saveVendor = async (req, res) => {
  try {
    const companyId = req.user?.company_id || 1;
    const v = req.body;
    await db.query(
      `INSERT INTO pur_vendors (id, company_id, vendor_code, name, contact_person, phone, email, gstin, address, payment_terms, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         name=VALUES(name), contact_person=VALUES(contact_person), phone=VALUES(phone),
         email=VALUES(email), gstin=VALUES(gstin), address=VALUES(address),
         payment_terms=VALUES(payment_terms), status=VALUES(status)`,
      [
        v.id, companyId, v.vendor_code, v.name, v.contact_person || '', v.phone || '',
        v.email || '', v.gstin || '', v.address || '', v.payment_terms || 'Net 30', v.status || 'Active',
      ]
    );
    res.status(201).json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

exports.deleteVendor = async (req, res) => {
  try {
    const companyId = req.user?.company_id || 1;
    await db.query('DELETE FROM pur_vendors WHERE company_id = ? AND id = ?', [companyId, req.params.id]);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

// 3. PURCHASE QUEUE
exports.addToQueue = async (req, res) => {
  try {
    const companyId = req.user?.company_id || 1;
    const r = req.body;
    await db.query(
      `INSERT INTO pur_queue (
        id, company_id, request_no, product_id, sku_code, product_name, category,
        warehouse_id, warehouse_name, bin_code, requested_qty, uom,
        estimated_unit_price, priority, status, requested_by, required_by_date, remarks, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON DUPLICATE KEY UPDATE status=VALUES(status)`,
      [
        r.id, companyId, r.request_no, r.product_id, r.sku_code, r.product_name, r.category || 'Raw Material',
        r.warehouse_id || '', r.warehouse_name || '', r.bin_code || '',
        Number(r.requested_qty || 1), r.uom || 'Pcs', Number(r.estimated_unit_price || 0),
        r.priority || 'normal', r.status || 'poCreated', r.requested_by || 'Staff',
        toSqlDate(r.required_by_date) || toSqlDate(new Date()), r.remarks || '',
        toSqlDate(r.created_at) || toSqlDate(new Date()),
      ]
    );
    res.status(201).json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

exports.removeFromQueue = async (req, res) => {
  try {
    const companyId = req.user?.company_id || 1;
    await db.query('DELETE FROM pur_queue WHERE company_id = ? AND id = ?', [companyId, req.params.id]);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

// 4. PURCHASE ORDERS (UPSERT)
exports.saveOrder = async (req, res) => {
  try {
    const companyId = req.user?.company_id || 1;
    const o = req.body;
    await db.query(
      `INSERT INTO pur_orders (
        id, company_id, po_number, linked_request_id, linked_request_no,
        product_id, sku_code, product_name, category, warehouse_name, bin_code,
        quantity, uom, purchase_mode, pop_price, online_price, final_unit_cost,
        company_or_store_name, product_link, recipient_name, expected_arrival_date,
        created_at, remarks, approval_status, approval_date, rejection_reason,
        is_received_in_inventory, received_date, is_rejected_by_inventory,
        inventory_rejected_by, inventory_rejection_reason, inventory_rejection_date
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON DUPLICATE KEY UPDATE
        expected_arrival_date=VALUES(expected_arrival_date),
        approval_status=VALUES(approval_status),
        approval_date=VALUES(approval_date),
        rejection_reason=VALUES(rejection_reason),
        is_received_in_inventory=VALUES(is_received_in_inventory),
        received_date=VALUES(received_date),
        is_rejected_by_inventory=VALUES(is_rejected_by_inventory),
        inventory_rejected_by=VALUES(inventory_rejected_by),
        inventory_rejection_reason=VALUES(inventory_rejection_reason),
        inventory_rejection_date=VALUES(inventory_rejection_date)`,
      [
        o.id, companyId, o.po_number, o.linked_request_id || null, o.linked_request_no || null,
        o.product_id, o.sku_code, o.product_name, o.category || 'Raw Material',
        o.warehouse_name || '', o.bin_code || '', Number(o.quantity || 1), o.uom || 'Pcs',
        o.purchase_mode || 'popOffline', Number(o.pop_price || 0), Number(o.online_price || 0),
        Number(o.final_unit_cost || 0), o.company_or_store_name || '', o.product_link || '',
        o.recipient_name || '', toSqlDate(o.expected_arrival_date) || toSqlDate(new Date()),
        toSqlDate(o.created_at) || toSqlDate(new Date()), o.remarks || '',
        o.approval_status || 'approved', toSqlDate(o.approval_date), o.rejection_reason || '',
        o.is_received_in_inventory ? 1 : 0, toSqlDate(o.received_date),
        o.is_rejected_by_inventory ? 1 : 0, o.inventory_rejected_by || '',
        o.inventory_rejection_reason || '', toSqlDate(o.inventory_rejection_date),
      ]
    );

    if (o.linked_request_id) {
      await db.query('DELETE FROM pur_queue WHERE company_id = ? AND id = ?', [companyId, o.linked_request_id]);
    }

    res.status(201).json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

// 5. REQUISITION REJECTIONS
exports.saveRejection = async (req, res) => {
  try {
    const companyId = req.user?.company_id || 1;
    const { request_id, rejected_by, reason } = req.body;
    await db.query(
      `INSERT INTO pur_request_rejections (request_id, company_id, rejected_by, reason)
       VALUES (?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE rejected_by=VALUES(rejected_by), reason=VALUES(reason)`,
      [request_id, companyId, rejected_by || 'Staff', reason || '']
    );
    res.status(201).json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};