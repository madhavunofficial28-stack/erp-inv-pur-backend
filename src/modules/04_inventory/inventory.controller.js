const db = require('../../config/db');

const toSqlDate = (val) => {
  if (!val) return null;
  const d = new Date(val);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString().slice(0, 19).replace('T', ' ');
};

// 1. GET FULL CATALOGUE & STATE
exports.getCatalogue = async (req, res) => {
  try {
    const companyId = req.user?.company_id || 1;

    const [warehouses] = await db.query(
      'SELECT * FROM inv_warehouses WHERE company_id = ? ORDER BY created_at DESC',
      [companyId]
    );
    const [bins] = await db.query(
      'SELECT * FROM inv_bins WHERE company_id = ?',
      [companyId]
    );
    const [categories] = await db.query(
      'SELECT * FROM inv_categories WHERE company_id = ? ORDER BY name ASC',
      [companyId]
    );
    const [subCats] = await db.query(
      'SELECT category_name, sub_category_name FROM inv_sub_categories WHERE company_id = ?',
      [companyId]
    );
    const [products] = await db.query(
      'SELECT * FROM inv_products WHERE company_id = ? ORDER BY updated_at DESC',
      [companyId]
    );
    const [productRequests] = await db.query(
      'SELECT * FROM inv_product_requests WHERE company_id = ? ORDER BY created_at DESC',
      [companyId]
    );
    const [stockRequests] = await db.query(
      'SELECT * FROM inv_stock_requests WHERE company_id = ? ORDER BY created_at DESC',
      [companyId]
    );
    const [projects] = await db.query(
      'SELECT * FROM inv_projects WHERE company_id = ? ORDER BY start_date DESC',
      [companyId]
    );
    const [projectLogs] = await db.query(
      'SELECT * FROM inv_project_material_logs WHERE company_id = ? ORDER BY log_date DESC',
      [companyId]
    );

    const binsByWh = {};
    for (const b of bins) {
      if (!binsByWh[b.warehouse_id]) binsByWh[b.warehouse_id] = [];
      binsByWh[b.warehouse_id].push(b);
    }
    const whWithBins = warehouses.map((w) => ({
      ...w,
      bins: binsByWh[w.id] || [],
    }));

    const subCategoriesMap = {};
    for (const s of subCats) {
      const k = s.category_name.toLowerCase();
      if (!subCategoriesMap[k]) subCategoriesMap[k] = [];
      subCategoriesMap[k].push(s.sub_category_name);
    }

    res.json({
      success: true,
      warehouses: whWithBins,
      categories,
      subCategories: subCategoriesMap,
      products,
      productRequests,
      stockRequests,
      projects,
      projectLogs,
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

// 2. GET STOCK LEDGER
exports.getLedger = async (req, res) => {
  try {
    const companyId = req.user?.company_id || 1;
    const [ledger] = await db.query(
      'SELECT * FROM inv_transactions WHERE company_id = ? ORDER BY created_at DESC',
      [companyId]
    );
    res.json({ success: true, ledger });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

// 3. WAREHOUSES & BINS
exports.addWarehouse = async (req, res) => {
  try {
    const companyId = req.user?.company_id || 1;
    const { id, warehouse_code, name, type, manager_name, max_capacity, status, bins = [] } = req.body;
    const whId = id || `WH-${Date.now()}`;

    await db.query(
      `INSERT INTO inv_warehouses (id, company_id, warehouse_code, name, type, manager_name, max_capacity, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE name=VALUES(name), type=VALUES(type), manager_name=VALUES(manager_name), max_capacity=VALUES(max_capacity)`,
      [whId, companyId, warehouse_code, name, type || 'General Store', manager_name || '', max_capacity || 2000, status || 'Active']
    );

    for (const b of bins) {
      await db.query(
        `INSERT INTO inv_bins (id, company_id, warehouse_id, zone_code, rack_code, bin_code, capacity_units)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE capacity_units=VALUES(capacity_units)`,
        [b.id || `BIN-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, companyId, whId, b.zone_code || 'Z1', b.rack_code || 'R01', b.bin_code || 'B01', b.capacity_units || 500]
      );
    }

    res.status(201).json({ success: true, id: whId });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

exports.deleteWarehouse = async (req, res) => {
  try {
    const companyId = req.user?.company_id || 1;
    const { id } = req.params;
    await db.query('DELETE FROM inv_products WHERE company_id = ? AND warehouse_id = ?', [companyId, id]);
    await db.query('DELETE FROM inv_warehouses WHERE company_id = ? AND id = ?', [companyId, id]);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

exports.addBinsToWarehouse = async (req, res) => {
  try {
    const companyId = req.user?.company_id || 1;
    const { id } = req.params;
    const { bins = [] } = req.body;
    for (const b of bins) {
      await db.query(
        `INSERT INTO inv_bins (id, company_id, warehouse_id, zone_code, rack_code, bin_code, capacity_units)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE capacity_units=VALUES(capacity_units)`,
        [b.id, companyId, id, b.zone_code, b.rack_code, b.bin_code, b.capacity_units || 500]
      );
    }
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

exports.deleteBin = async (req, res) => {
  try {
    const companyId = req.user?.company_id || 1;
    const { binId } = req.params;
    await db.query('DELETE FROM inv_bins WHERE company_id = ? AND id = ?', [companyId, binId]);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

// 4. CATEGORIES & SUB-CATEGORIES
exports.addCategory = async (req, res) => {
  try {
    const companyId = req.user?.company_id || 1;
    const { id, category_code, name, description, status } = req.body;
    const catId = id || `CAT-${Date.now()}`;
    await db.query(
      `INSERT INTO inv_categories (id, company_id, category_code, name, description, status)
       VALUES (?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE name=VALUES(name), description=VALUES(description)`,
      [catId, companyId, category_code, name, description || '', status || 'Active']
    );
    res.status(201).json({ success: true, id: catId });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

exports.deleteCategory = async (req, res) => {
  try {
    const companyId = req.user?.company_id || 1;
    const { name } = req.params;
    await db.query('DELETE FROM inv_categories WHERE company_id = ? AND LOWER(name) = LOWER(?)', [companyId, name]);
    await db.query('DELETE FROM inv_sub_categories WHERE company_id = ? AND LOWER(category_name) = LOWER(?)', [companyId, name]);
    await db.query('DELETE FROM inv_products WHERE company_id = ? AND LOWER(category) = LOWER(?)', [companyId, name]);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

exports.addSubCategory = async (req, res) => {
  try {
    const companyId = req.user?.company_id || 1;
    const { category_name, sub_category_name } = req.body;
    await db.query(
      `INSERT IGNORE INTO inv_sub_categories (company_id, category_name, sub_category_name) VALUES (?, ?, ?)`,
      [companyId, category_name, sub_category_name]
    );
    res.status(201).json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

exports.deleteSubCategory = async (req, res) => {
  try {
    const companyId = req.user?.company_id || 1;
    const { category_name, sub_category_name } = req.body;
    await db.query(
      'DELETE FROM inv_sub_categories WHERE company_id = ? AND LOWER(category_name) = LOWER(?) AND LOWER(sub_category_name) = LOWER(?)',
      [companyId, category_name, sub_category_name]
    );
    await db.query(
      'DELETE FROM inv_products WHERE company_id = ? AND LOWER(category) = LOWER(?) AND LOWER(sub_category) = LOWER(?)',
      [companyId, category_name, sub_category_name]
    );
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

// 5. PRODUCTS (UPSERT)
exports.saveProduct = async (req, res) => {
  try {
    const companyId = req.user?.company_id || 1;
    const p = req.body;
    const prodId = p.id || `PRD-${Date.now()}`;

    const [existing] = await db.query(
      'SELECT id FROM inv_products WHERE id = ? AND company_id = ?',
      [prodId, companyId]
    );

    await db.query(
      `INSERT INTO inv_products (
        id, company_id, sku_code, product_name, category, sub_category, uom,
        warehouse_id, warehouse_name, bin_id, bin_code,
        purchase_price, selling_price, min_reorder_level, current_stock, expiry_date
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON DUPLICATE KEY UPDATE
        sku_code=VALUES(sku_code), product_name=VALUES(product_name),
        category=VALUES(category), sub_category=VALUES(sub_category), uom=VALUES(uom),
        warehouse_id=VALUES(warehouse_id), warehouse_name=VALUES(warehouse_name),
        bin_id=VALUES(bin_id), bin_code=VALUES(bin_code),
        purchase_price=VALUES(purchase_price), selling_price=VALUES(selling_price),
        min_reorder_level=VALUES(min_reorder_level), current_stock=VALUES(current_stock),
        expiry_date=VALUES(expiry_date)`,
      [
        prodId, companyId, p.sku_code, p.product_name, p.category || 'Raw Material',
        p.sub_category || 'General', p.uom || 'Pcs', p.warehouse_id || '',
        p.warehouse_name || '', p.bin_id || '', p.bin_code || '',
        Number(p.purchase_price || 0), Number(p.selling_price || 0),
        Number(p.min_reorder_level || 10), Number(p.current_stock || 0),
        toSqlDate(p.expiry_date),
      ]
    );

    if (existing.length === 0 && Number(p.current_stock || 0) > 0) {
      await db.query(
        `INSERT INTO inv_transactions (
          id, company_id, txn_code, product_id, sku_code, product_name, uom,
          warehouse_id, warehouse_name, bin_code, txn_type, quantity_changed,
          running_balance, unit_cost, reference_doc_no, supplier_or_department, requested_by, remarks
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'INWARD_GRN', ?, ?, ?, 'OPENING-BAL', 'Opening Catalogue Registration', 'Inventory Admin', 'Initial stock balance')`,
        [
          `TXN-${Date.now()}`, companyId, `TXN-${Math.floor(9000 + Math.random() * 999)}`,
          prodId, p.sku_code, p.product_name, p.uom || 'Pcs',
          p.warehouse_id || '', p.warehouse_name || '', p.bin_code || '',
          Number(p.current_stock), Number(p.current_stock), Number(p.purchase_price || 0),
        ]
      );
    }

    res.json({ success: true, id: prodId });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

// 6. GRN INWARD
exports.receiveStockGrn = async (req, res) => {
  try {
    const companyId = req.user?.company_id || 1;
    const {
      product_id, warehouse_id, warehouse_name, bin_code,
      qty_received, unit_cost, reference_doc_no, supplier_name, received_by, remarks,
    } = req.body;

    const [rows] = await db.query(
      'SELECT * FROM inv_products WHERE id = ? AND company_id = ?',
      [product_id, companyId]
    );
    if (rows.length === 0) {
      return res.status(404).json({ success: false, message: 'Product not found.' });
    }

    const prod = rows[0];
    const newStock = Number(prod.current_stock) + Number(qty_received);

    await db.query(
      `UPDATE inv_products SET current_stock = ?, purchase_price = ?, warehouse_id = ?, warehouse_name = ?, bin_code = ?
       WHERE id = ? AND company_id = ?`,
      [newStock, Number(unit_cost), warehouse_id || prod.warehouse_id, warehouse_name || prod.warehouse_name, bin_code || prod.bin_code, product_id, companyId]
    );

    await db.query(
      `INSERT INTO inv_transactions (
        id, company_id, txn_code, product_id, sku_code, product_name, uom,
        warehouse_id, warehouse_name, bin_code, txn_type, quantity_changed,
        running_balance, unit_cost, reference_doc_no, supplier_or_department, requested_by, remarks
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'INWARD_GRN', ?, ?, ?, ?, ?, ?, ?)`,
      [
        `TXN-${Date.now()}`, companyId, `TXN-${Math.floor(9000 + Math.random() * 999)}`,
        prod.id, prod.sku_code, prod.product_name, prod.uom,
        warehouse_id || prod.warehouse_id, warehouse_name || prod.warehouse_name, bin_code || prod.bin_code,
        Number(qty_received), newStock, Number(unit_cost),
        reference_doc_no || 'GRN', supplier_name || 'Supplier', received_by || 'Store Staff', remarks || '',
      ]
    );

    res.json({ success: true, new_stock: newStock });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

// 7. MATERIAL ISSUE OUTWARD
exports.issueMaterialOutward = async (req, res) => {
  try {
    const companyId = req.user?.company_id || 1;
    const { product_id, qty_to_issue, issue_slip_no, department, requested_by, remarks } = req.body;

    const [rows] = await db.query(
      'SELECT * FROM inv_products WHERE id = ? AND company_id = ?',
      [product_id, companyId]
    );
    if (rows.length === 0) {
      return res.status(404).json({ success: false, message: 'Product not found.' });
    }

    const prod = rows[0];
    if (Number(qty_to_issue) > Number(prod.current_stock)) {
      return res.status(400).json({
        success: false,
        message: `Insufficient stock! Available: ${prod.current_stock} ${prod.uom}`,
      });
    }

    const newStock = Number(prod.current_stock) - Number(qty_to_issue);
    await db.query('UPDATE inv_products SET current_stock = ? WHERE id = ? AND company_id = ?', [newStock, product_id, companyId]);

    await db.query(
      `INSERT INTO inv_transactions (
        id, company_id, txn_code, product_id, sku_code, product_name, uom,
        warehouse_id, warehouse_name, bin_code, txn_type, quantity_changed,
        running_balance, unit_cost, reference_doc_no, supplier_or_department, requested_by, remarks
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'MATERIAL_ISSUE', ?, ?, ?, ?, ?, ?, ?)`,
      [
        `TXN-${Date.now()}`, companyId, `TXN-${Math.floor(9000 + Math.random() * 999)}`,
        prod.id, prod.sku_code, prod.product_name, prod.uom,
        prod.warehouse_id, prod.warehouse_name, prod.bin_code,
        -Math.abs(Number(qty_to_issue)), newStock, Number(prod.purchase_price),
        issue_slip_no || 'ISS', department || 'Production', requested_by || 'Staff', remarks || '',
      ]
    );

    res.json({ success: true, new_stock: newStock });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

// 8. STOCK ADJUSTMENT (DAMAGE / PROJECT RETURN)
exports.recordAdjustment = async (req, res) => {
  try {
    const companyId = req.user?.company_id || 1;
    const { product_id, qty_delta, voucher_no, reason_type, reported_by, remarks } = req.body;

    const [rows] = await db.query(
      'SELECT * FROM inv_products WHERE id = ? AND company_id = ?',
      [product_id, companyId]
    );
    if (rows.length === 0) return res.status(404).json({ success: false, message: 'Product not found.' });

    const prod = rows[0];
    const newStock = Number(prod.current_stock) + Number(qty_delta);
    if (newStock < 0) return res.status(400).json({ success: false, message: 'Insufficient stock.' });

    await db.query('UPDATE inv_products SET current_stock = ? WHERE id = ? AND company_id = ?', [newStock, product_id, companyId]);

    await db.query(
      `INSERT INTO inv_transactions (
        id, company_id, txn_code, product_id, sku_code, product_name, uom,
        warehouse_id, warehouse_name, bin_code, txn_type, quantity_changed,
        running_balance, unit_cost, reference_doc_no, supplier_or_department, requested_by, remarks
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ADJUSTMENT', ?, ?, ?, ?, ?, ?, ?)`,
      [
        `TXN-ADJ-${Date.now()}`, companyId, voucher_no || `ADJ-${Date.now()}`,
        prod.id, prod.sku_code, prod.product_name, prod.uom,
        prod.warehouse_id, prod.warehouse_name, prod.bin_code,
        Number(qty_delta), newStock, Number(prod.purchase_price),
        voucher_no || 'ADJ', reason_type || 'Adjustment', reported_by || 'Store Staff', remarks || '',
      ]
    );

    res.json({ success: true, new_stock: newStock });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

// 9. PRODUCT REQUESTS (TO PURCHASE)
exports.saveProductRequest = async (req, res) => {
  try {
    const companyId = req.user?.company_id || 1;
    const r = req.body;
    await db.query(
      `INSERT INTO inv_product_requests (
        id, company_id, request_no, product_id, sku_code, product_name, category,
        warehouse_id, warehouse_name, bin_code, requested_qty, uom,
        estimated_unit_price, priority, status, requested_by, required_by_date, remarks, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON DUPLICATE KEY UPDATE status=VALUES(status), remarks=VALUES(remarks)`,
      [
        r.id, companyId, r.request_no, r.product_id, r.sku_code, r.product_name, r.category || 'Raw Material',
        r.warehouse_id || '', r.warehouse_name || '', r.bin_code || '',
        Number(r.requested_qty || 1), r.uom || 'Pcs', Number(r.estimated_unit_price || 0),
        r.priority || 'normal', r.status || 'pending', r.requested_by || 'Staff',
        toSqlDate(r.required_by_date) || toSqlDate(new Date()), r.remarks || '',
        toSqlDate(r.created_at) || toSqlDate(new Date()),
      ]
    );
    res.status(201).json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

exports.updateProductRequestStatus = async (req, res) => {
  try {
    const companyId = req.user?.company_id || 1;
    const { id } = req.params;
    const { status } = req.body;
    await db.query(
      'UPDATE inv_product_requests SET status = ? WHERE id = ? AND company_id = ?',
      [status, id, companyId]
    );
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

// 10. STOCK APPROVAL REQUESTS
exports.saveStockRequest = async (req, res) => {
  try {
    const companyId = req.user?.company_id || 1;
    const s = req.body;
    await db.query(
      `INSERT INTO inv_stock_requests (
        id, company_id, voucher_no, type, product_id, sku_code, product_name, category, uom,
        warehouse_id, warehouse_name, bin_code, quantity, good_qty, damaged_qty, unit_cost,
        priority, required_by_date, party_or_dept, requested_by, project_id, project_name,
        remarks, status, rejection_reason, forwarded_pr_no, created_at, actioned_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON DUPLICATE KEY UPDATE
        quantity=VALUES(quantity), unit_cost=VALUES(unit_cost), priority=VALUES(priority),
        remarks=VALUES(remarks), status=VALUES(status), rejection_reason=VALUES(rejection_reason),
        forwarded_pr_no=VALUES(forwarded_pr_no), actioned_at=VALUES(actioned_at)`,
      [
        s.id, companyId, s.voucher_no, s.type, s.product_id || '', s.sku_code, s.product_name,
        s.category || 'Raw Material', s.uom || 'Pcs', s.warehouse_id || '', s.warehouse_name || '',
        s.bin_code || '', Number(s.quantity || 0), Number(s.good_qty || 0), Number(s.damaged_qty || 0),
        Number(s.unit_cost || 0), s.priority || 'normal', toSqlDate(s.required_by_date),
        s.party_or_dept || '', s.requested_by || 'Staff', s.project_id || null, s.project_name || '',
        s.remarks || '', s.status || 'pending', s.rejection_reason || '', s.forwarded_pr_no || null,
        toSqlDate(s.created_at) || toSqlDate(new Date()), toSqlDate(s.actioned_at),
      ]
    );
    res.status(201).json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

// 11. PROJECTS & MATERIAL LOGS
exports.saveProject = async (req, res) => {
  try {
    const companyId = req.user?.company_id || 1;
    const p = req.body;
    await db.query(
      `INSERT INTO inv_projects (id, company_id, project_code, name, client_or_site, manager_name, start_date, status, remarks)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE name=VALUES(name), status=VALUES(status), remarks=VALUES(remarks)`,
      [
        p.id, companyId, p.project_code, p.name, p.client_or_site || '',
        p.manager_name || '', toSqlDate(p.start_date) || toSqlDate(new Date()),
        p.status || 'active', p.remarks || '',
      ]
    );
    res.status(201).json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

exports.saveProjectLog = async (req, res) => {
  try {
    const companyId = req.user?.company_id || 1;
    const l = req.body;
    await db.query(
      `INSERT INTO inv_project_material_logs (
        id, company_id, txn_no, project_id, type, product_id, sku_code, product_name,
        uom, quantity, unit_cost, handled_by, log_date, remarks
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON DUPLICATE KEY UPDATE quantity=VALUES(quantity), remarks=VALUES(remarks)`,
      [
        l.id, companyId, l.txn_no, l.project_id, l.type || 'materialIssue',
        l.product_id || '', l.sku_code, l.product_name, l.uom || 'Pcs',
        Number(l.quantity || 0), Number(l.unit_cost || 0), l.handled_by || '',
        toSqlDate(l.date) || toSqlDate(new Date()), l.remarks || '',
      ]
    );
    res.status(201).json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
};

// 12. BULK SYNC (FOR EXCEL IMPORT PERSISTENCE)
exports.bulkSync = async (req, res) => {
  const conn = await db.getConnection();
  try {
    const companyId = req.user?.company_id || 1;
    const {
      warehouses = [], categories = [], subCategories = {},
      products = [], transactions = [], projects = [], projectLogs = [],
    } = req.body;

    await conn.beginTransaction();

    for (const c of categories) {
      await conn.query(
        `INSERT INTO inv_categories (id, company_id, category_code, name, description, status)
         VALUES (?, ?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE name=VALUES(name)`,
        [c.id, companyId, c.category_code, c.name, c.description || '', c.status || 'Active']
      );
    }

    for (const [catName, subs] of Object.entries(subCategories)) {
      for (const s of subs) {
        await conn.query(
          'INSERT IGNORE INTO inv_sub_categories (company_id, category_name, sub_category_name) VALUES (?, ?, ?)',
          [companyId, catName, s]
        );
      }
    }

    for (const w of warehouses) {
      await conn.query(
        `INSERT INTO inv_warehouses (id, company_id, warehouse_code, name, type, manager_name, max_capacity, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE name=VALUES(name)`,
        [w.id, companyId, w.warehouse_code, w.name, w.type || 'General Store', w.manager_name || '', w.max_capacity || 2000, w.status || 'Active']
      );
      for (const b of (w.bins || [])) {
        await conn.query(
          `INSERT INTO inv_bins (id, company_id, warehouse_id, zone_code, rack_code, bin_code, capacity_units)
           VALUES (?, ?, ?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE capacity_units=VALUES(capacity_units)`,
          [b.id, companyId, w.id, b.zone_code, b.rack_code, b.bin_code, b.capacity_units || 500]
        );
      }
    }

    for (const p of products) {
      await conn.query(
        `INSERT INTO inv_products (
          id, company_id, sku_code, product_name, category, sub_category, uom,
          warehouse_id, warehouse_name, bin_id, bin_code,
          purchase_price, selling_price, min_reorder_level, current_stock, expiry_date
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON DUPLICATE KEY UPDATE
          product_name=VALUES(product_name), current_stock=VALUES(current_stock),
          purchase_price=VALUES(purchase_price), selling_price=VALUES(selling_price)`,
        [
          p.id, companyId, p.sku_code, p.product_name, p.category || 'Raw Material',
          p.sub_category || 'General', p.uom || 'Pcs', p.warehouse_id || '',
          p.warehouse_name || '', p.bin_id || '', p.bin_code || '',
          Number(p.purchase_price || 0), Number(p.selling_price || 0),
          Number(p.min_reorder_level || 10), Number(p.current_stock || 0), toSqlDate(p.expiry_date),
        ]
      );
    }

    for (const t of transactions) {
      await conn.query(
        `INSERT IGNORE INTO inv_transactions (
          id, company_id, txn_code, product_id, sku_code, product_name, uom,
          warehouse_id, warehouse_name, bin_code, txn_type, quantity_changed,
          running_balance, unit_cost, reference_doc_no, supplier_or_department, requested_by, remarks, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          t.id, companyId, t.txn_code, t.product_id, t.sku_code, t.product_name, t.uom || 'Pcs',
          t.warehouse_id || '', t.warehouse_name || '', t.bin_code || '', t.txn_type || 'INWARD_GRN',
          Number(t.quantity_changed || 0), Number(t.running_balance || 0), Number(t.unit_cost || 0),
          t.reference_doc_no || '', t.supplier_or_department || '', t.requested_by || '',
          t.remarks || '', toSqlDate(t.created_at) || toSqlDate(new Date()),
        ]
      );
    }

    for (const prj of projects) {
      await conn.query(
        `INSERT INTO inv_projects (id, company_id, project_code, name, client_or_site, manager_name, start_date, status, remarks)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE name=VALUES(name), status=VALUES(status)`,
        [prj.id, companyId, prj.project_code, prj.name, prj.client_or_site || '', prj.manager_name || '', toSqlDate(prj.start_date) || toSqlDate(new Date()), prj.status || 'active', prj.remarks || '']
      );
    }

    for (const l of projectLogs) {
      await conn.query(
        `INSERT IGNORE INTO inv_project_material_logs (
          id, company_id, txn_no, project_id, type, product_id, sku_code, product_name,
          uom, quantity, unit_cost, handled_by, log_date, remarks
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [l.id, companyId, l.txn_no, l.project_id, l.type || 'materialIssue', l.product_id || '', l.sku_code, l.product_name, l.uom || 'Pcs', Number(l.quantity || 0), Number(l.unit_cost || 0), l.handled_by || '', toSqlDate(l.date) || toSqlDate(new Date()), l.remarks || '']
      );
    }

    await conn.commit();
    res.json({ success: true, message: 'Bulk sync saved to MySQL.' });
  } catch (err) {
    await conn.rollback();
    res.status(500).json({ success: false, message: err.message });
  } finally {
    conn.release();
  }
};