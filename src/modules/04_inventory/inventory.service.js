const XLSX = require('xlsx');
const db = require('../../config/db');
const { createHttpError } = require('../../middlewares/error.middleware');
const {
  toSqlDate,
  normalizeBinGroup,
  colLettersToIndex,
  looksLikeFormulaOrSummary,
  parseExcelInt,
  parseExcelDouble,
  parseExcelDateSql,
  pickField,
} = require('../../utils/inv_pur.utils');

// ============================================================================
// 1. CATALOGUE & LEDGER READS
// ============================================================================
async function getCatalogue(companyId) {
  const [warehouses] = await db.query(
    'SELECT * FROM inv_warehouses WHERE company_id = ? ORDER BY created_at DESC',
    [companyId]
  );
  const [bins] = await db.query(
    'SELECT * FROM inv_bins WHERE company_id = ?',
    [companyId]
  );
  const [categories] = await db.query(
    'SELECT * FROM inv_categories WHERE company_id = ? ORDER BY created_at ASC',
    [companyId]
  );
  const [subRows] = await db.query(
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
    'SELECT * FROM inv_projects WHERE company_id = ? ORDER BY created_at DESC',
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
  const warehousesWithBins = warehouses.map((w) => ({
    ...w,
    bins: binsByWh[w.id] || [],
  }));

  const subCategories = {};
  for (const row of subRows) {
    const key = row.category_name;
    if (!subCategories[key]) subCategories[key] = [];
    subCategories[key].push(row.sub_category_name);
  }

  return {
    warehouses: warehousesWithBins,
    categories,
    subCategories,
    products,
    productRequests,
    stockRequests,
    projects,
    projectLogs,
  };
}

async function getLedger(companyId) {
  const [ledger] = await db.query(
    'SELECT * FROM inv_transactions WHERE company_id = ? ORDER BY created_at DESC LIMIT 2000',
    [companyId]
  );
  return ledger;
}

// ============================================================================
// 2. WAREHOUSES & BINS (WITH CASCADE RENAMES)
// ============================================================================
async function addWarehouse(companyId, body) {
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    const id = body.id || `WH-${Date.now()}`;
    await conn.query(
      `INSERT INTO inv_warehouses (id, company_id, warehouse_code, name, type, manager_name, max_capacity, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         warehouse_code=VALUES(warehouse_code), name=VALUES(name),
         type=VALUES(type), manager_name=VALUES(manager_name),
         max_capacity=VALUES(max_capacity), status=VALUES(status)`,
      [
        id,
        companyId,
        (body.warehouse_code || 'WH-01').trim().toUpperCase(),
        (body.name || 'Main Store').trim(),
        (body.type || 'General Store').trim(),
        (body.manager_name || 'Store Manager').trim(),
        Number(body.max_capacity || 2000),
        body.status || 'Active',
      ]
    );

    for (const b of body.bins || []) {
      await conn.query(
        `INSERT INTO inv_bins (id, company_id, warehouse_id, zone_code, rack_code, bin_code, capacity_units)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE zone_code=VALUES(zone_code), rack_code=VALUES(rack_code), bin_code=VALUES(bin_code)`,
        [
          b.id || `BIN-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          companyId,
          id,
          b.zone_code || 'Z1',
          b.rack_code || 'R01',
          b.bin_code || 'B01',
          Number(b.capacity_units || 500),
        ]
      );
    }

    await conn.commit();
    return { id };
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}

async function updateWarehouse(companyId, id, { warehouse_code, name, type, manager_name }) {
  const cleanCode = (warehouse_code || '').trim().toUpperCase();
  const cleanName = (name || '').trim();
  if (!cleanCode || !cleanName) {
    throw createHttpError(400, 'Warehouse code and name are required.');
  }

  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();

    const [existing] = await conn.query(
      'SELECT * FROM inv_warehouses WHERE id = ? AND company_id = ?',
      [id, companyId]
    );
    if (existing.length === 0) throw createHttpError(404, 'Warehouse not found.');

    const [dup] = await conn.query(
      'SELECT id FROM inv_warehouses WHERE company_id = ? AND id != ? AND LOWER(name) = LOWER(?)',
      [companyId, id, cleanName]
    );
    if (dup.length > 0) throw createHttpError(400, `Warehouse "${cleanName}" already exists.`);

    const oldName = existing[0].name;

    await conn.query(
      `UPDATE inv_warehouses
       SET warehouse_code = ?, name = ?,
           type = COALESCE(NULLIF(?, ''), type),
           manager_name = COALESCE(NULLIF(?, ''), manager_name)
       WHERE id = ? AND company_id = ?`,
      [cleanCode, cleanName, (type || '').trim(), (manager_name || '').trim(), id, companyId]
    );

    await conn.query(
      `UPDATE inv_products SET warehouse_name = ?
       WHERE company_id = ? AND (warehouse_id = ? OR LOWER(warehouse_name) = LOWER(?))`,
      [cleanName, companyId, id, oldName]
    );

    await conn.query(
      `UPDATE inv_transactions SET warehouse_name = ?
       WHERE company_id = ? AND (warehouse_id = ? OR LOWER(warehouse_name) = LOWER(?))`,
      [cleanName, companyId, id, oldName]
    );

    await conn.commit();
    return { message: `Warehouse "${cleanName}" (${cleanCode}) updated successfully.` };
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}

async function deleteWarehouse(companyId, id) {
  await db.query('DELETE FROM inv_warehouses WHERE id = ? AND company_id = ?', [id, companyId]);
}

async function addBinsToWarehouse(companyId, warehouseId, bins) {
  for (const b of bins) {
    await db.query(
      `INSERT INTO inv_bins (id, company_id, warehouse_id, zone_code, rack_code, bin_code, capacity_units)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE zone_code=VALUES(zone_code), rack_code=VALUES(rack_code), bin_code=VALUES(bin_code)`,
      [
        b.id || `BIN-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        companyId,
        warehouseId,
        b.zone_code || 'Z1',
        b.rack_code || 'R01',
        b.bin_code || 'ALL',
        Number(b.capacity_units || 500),
      ]
    );
  }
}

async function renameBin(companyId, warehouseId, { old_bin_code, new_bin_code }) {
  const oldNorm = normalizeBinGroup(old_bin_code);
  const newNorm = normalizeBinGroup(new_bin_code);
  if (!oldNorm || !newNorm) {
    throw createHttpError(400, 'Valid old and new bin codes are required.');
  }

  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();

    const [whRows] = await conn.query(
      'SELECT * FROM inv_warehouses WHERE id = ? AND company_id = ?',
      [warehouseId, companyId]
    );
    if (whRows.length === 0) throw createHttpError(404, 'Warehouse not found.');

    const whName = whRows[0].name;
    const [bins] = await conn.query(
      'SELECT * FROM inv_bins WHERE warehouse_id = ? AND company_id = ?',
      [warehouseId, companyId]
    );

    const hasDup = bins.some((b) => {
      const norm = normalizeBinGroup(`${b.zone_code}-${b.rack_code}-${b.bin_code}`).toLowerCase();
      return norm !== oldNorm.toLowerCase() && norm === newNorm.toLowerCase();
    });
    if (hasDup) throw createHttpError(400, `Rack Bin "${newNorm}" already exists.`);

    const parts = newNorm.split('-').map((s) => s.trim()).filter(Boolean);
    const zoneCode = parts[0] || 'Z1';
    const rackCode = parts[1] || 'R01';
    const singleBin = parts.length > 2 ? parts.slice(2).join('-') : 'ALL';

    for (const b of bins) {
      if (normalizeBinGroup(`${b.zone_code}-${b.rack_code}-${b.bin_code}`).toLowerCase() === oldNorm.toLowerCase()) {
        await conn.query(
          'UPDATE inv_bins SET zone_code = ?, rack_code = ?, bin_code = ? WHERE id = ? AND company_id = ?',
          [zoneCode, rackCode, singleBin, b.id, companyId]
        );
      }
    }

    const [products] = await conn.query(
      'SELECT id, bin_code FROM inv_products WHERE company_id = ? AND (warehouse_id = ? OR LOWER(warehouse_name) = LOWER(?))',
      [companyId, warehouseId, whName]
    );
    for (const p of products) {
      if (normalizeBinGroup(p.bin_code).toLowerCase() === oldNorm.toLowerCase()) {
        await conn.query(
          'UPDATE inv_products SET bin_code = ? WHERE id = ? AND company_id = ?',
          [newNorm, p.id, companyId]
        );
      }
    }

    const [txns] = await conn.query(
      'SELECT id, bin_code FROM inv_transactions WHERE company_id = ? AND (warehouse_id = ? OR LOWER(warehouse_name) = LOWER(?))',
      [companyId, warehouseId, whName]
    );
    for (const t of txns) {
      if (normalizeBinGroup(t.bin_code).toLowerCase() === oldNorm.toLowerCase()) {
        await conn.query(
          'UPDATE inv_transactions SET bin_code = ? WHERE id = ? AND company_id = ?',
          [newNorm, t.id, companyId]
        );
      }
    }

    await conn.commit();
    return { message: `Rack Bin renamed to "${newNorm}".`, updatedBinLabel: newNorm };
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}

async function deleteBin(companyId, binId) {
  await db.query('DELETE FROM inv_bins WHERE id = ? AND company_id = ?', [binId, companyId]);
}

// ============================================================================
// 3. CATEGORIES & SUB-CATEGORIES (WITH CASCADE RENAMES)
// ============================================================================
async function addCategory(companyId, body) {
  await db.query(
    `INSERT INTO inv_categories (id, company_id, category_code, name, description, status)
     VALUES (?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE category_code=VALUES(category_code), name=VALUES(name), description=VALUES(description)`,
    [
      body.id || `CAT-${Date.now()}`,
      companyId,
      (body.category_code || 'CAT-01').trim().toUpperCase(),
      (body.name || '').trim(),
      (body.description || '').trim(),
      body.status || 'Active',
    ]
  );
}

async function updateCategory(companyId, id, { category_code, name, description }) {
  const cleanCode = (category_code || '').trim().toUpperCase();
  const cleanName = (name || '').trim();
  if (!cleanCode || !cleanName) {
    throw createHttpError(400, 'Category code and name are required.');
  }

  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();

    const [existing] = await conn.query(
      'SELECT * FROM inv_categories WHERE id = ? AND company_id = ?',
      [id, companyId]
    );
    if (existing.length === 0) throw createHttpError(404, 'Category not found.');

    const [dup] = await conn.query(
      'SELECT id FROM inv_categories WHERE company_id = ? AND id != ? AND LOWER(name) = LOWER(?)',
      [companyId, id, cleanName]
    );
    if (dup.length > 0) throw createHttpError(400, `Category "${cleanName}" already exists.`);

    const oldName = existing[0].name;

    await conn.query(
      'UPDATE inv_categories SET category_code = ?, name = ?, description = ? WHERE id = ? AND company_id = ?',
      [cleanCode, cleanName, (description || '').trim(), id, companyId]
    );

    if (oldName.toLowerCase() !== cleanName.toLowerCase()) {
      await conn.query(
        'UPDATE IGNORE inv_sub_categories SET category_name = ? WHERE company_id = ? AND LOWER(category_name) = LOWER(?)',
        [cleanName, companyId, oldName]
      );
      await conn.query(
        'UPDATE inv_products SET category = ? WHERE company_id = ? AND LOWER(category) = LOWER(?)',
        [cleanName, companyId, oldName]
      );
    }

    await conn.commit();
    return { message: `Category "${cleanName}" (${cleanCode}) updated.` };
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}

async function deleteCategory(companyId, name) {
  await db.query(
    'DELETE FROM inv_categories WHERE company_id = ? AND LOWER(name) = LOWER(?)',
    [companyId, decodeURIComponent(name)]
  );
  await db.query(
    'DELETE FROM inv_sub_categories WHERE company_id = ? AND LOWER(category_name) = LOWER(?)',
    [companyId, decodeURIComponent(name)]
  );
}

async function addSubCategory(companyId, { category_name, sub_category_name }) {
  if (!category_name || !sub_category_name) return;
  await db.query(
    'INSERT IGNORE INTO inv_sub_categories (company_id, category_name, sub_category_name) VALUES (?, ?, ?)',
    [companyId, category_name.trim(), sub_category_name.trim()]
  );
}

async function renameSubCategory(companyId, { category_name, old_sub_category, new_sub_category }) {
  const cleanCat = (category_name || '').trim();
  const cleanOld = (old_sub_category || '').trim();
  const cleanNew = (new_sub_category || '').trim();
  if (!cleanCat || !cleanOld || !cleanNew) {
    throw createHttpError(400, 'Category, old and new sub-category names are required.');
  }

  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();

    await conn.query(
      `UPDATE IGNORE inv_sub_categories SET sub_category_name = ?
       WHERE company_id = ? AND LOWER(category_name) = LOWER(?) AND LOWER(sub_category_name) = LOWER(?)`,
      [cleanNew, companyId, cleanCat, cleanOld]
    );
    await conn.query(
      `UPDATE inv_products SET sub_category = ?
       WHERE company_id = ? AND LOWER(category) = LOWER(?)
       AND LOWER(COALESCE(NULLIF(sub_category, ''), 'General')) = LOWER(?)`,
      [cleanNew, companyId, cleanCat, cleanOld]
    );

    await conn.commit();
    return { message: `Sub-Category renamed to "${cleanNew}".`, updatedSubName: cleanNew };
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}

async function deleteSubCategory(companyId, { category_name, sub_category_name }) {
  await db.query(
    `DELETE FROM inv_sub_categories
     WHERE company_id = ? AND LOWER(category_name) = LOWER(?) AND LOWER(sub_category_name) = LOWER(?)`,
    [companyId, (category_name || '').trim(), (sub_category_name || '').trim()]
  );
}

// ============================================================================
// 4. PRODUCTS, GRN, MATERIAL ISSUE, ADJUSTMENTS & PROJECT RETURNS
// ============================================================================
async function saveProduct(companyId, p) {
  const id = p.id || `PRD-${Date.now()}`;
  const cleanSku = (p.sku_code || '').trim().toUpperCase();
  const cleanName = (p.product_name || '').trim().replace(/\s+/g, ' ');

  if (!cleanSku || !cleanName) {
    throw createHttpError(400, 'SKU Code and Product Name are required.');
  }

  // 1. Duplicate SKU check (excluding current product in edit mode)
  const [dupSku] = await db.query(
    `SELECT id, sku_code FROM inv_products
     WHERE company_id = ? AND id != ? AND UPPER(TRIM(sku_code)) = ?
     LIMIT 1`,
    [companyId, id, cleanSku]
  );
  if (dupSku.length > 0) {
    throw createHttpError(409, `SKU "${cleanSku}" already exists.`);
  }

  // 2. Duplicate Product Name check across different SKUs
  const [dupName] = await db.query(
    `SELECT id, sku_code, product_name FROM inv_products
     WHERE company_id = ? AND id != ? AND LOWER(TRIM(product_name)) = LOWER(?)
     LIMIT 1`,
    [companyId, id, cleanName]
  );
  if (dupName.length > 0) {
    throw createHttpError(
      409,
      `Product "${cleanName}" already exists under SKU "${dupName[0].sku_code}".`
    );
  }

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
      id,
      companyId,
      cleanSku,
      cleanName,
      (p.category || 'Raw Material').trim(),
      (p.sub_category || 'General').trim(),
      (p.uom || 'Pcs').trim(),
      p.warehouse_id || '',
      p.warehouse_name || '',
      p.bin_id || '',
      p.bin_code || '',
      Number(p.purchase_price || 0),
      Number(p.selling_price || 0),
      Number(p.min_reorder_level || 10),
      Number(p.current_stock || 0),
      toSqlDate(p.expiry_date),
    ]
  );
  return { id };
}

async function receiveStockGrn(companyId, body) {
  const qty = Number(body.qty_received || 0);
  if (qty <= 0) throw createHttpError(400, 'Received quantity must be greater than 0.');

  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();

    const [prods] = await conn.query(
      'SELECT * FROM inv_products WHERE id = ? AND company_id = ? FOR UPDATE',
      [body.product_id, companyId]
    );
    if (prods.length === 0) throw createHttpError(404, 'Product not found.');

    const prod = prods[0];
    const oldStock = Number(prod.current_stock || 0);
    const oldPrice = Number(prod.purchase_price || 0);
    const newStock = oldStock + qty;
    const incomingCost = Number(body.unit_cost ?? oldPrice);

    // Moving Weighted Average Cost (WAC):
    // ((OldStock * OldPrice) + (NewQty * NewPrice)) / TotalStock
    const weightedAvgPrice =
      oldStock > 0 && newStock > 0
        ? Number((((oldStock * oldPrice) + (qty * incomingCost)) / newStock).toFixed(4))
        : incomingCost;

    await conn.query(
      `UPDATE inv_products
       SET current_stock = ?, purchase_price = ?,
           warehouse_name = COALESCE(NULLIF(?, ''), warehouse_name),
           bin_code = COALESCE(NULLIF(?, ''), bin_code)
       WHERE id = ? AND company_id = ?`,
      [newStock, weightedAvgPrice, body.warehouse_name || '', body.bin_code || '', prod.id, companyId]
    );

    const baseRemarks = (body.remarks || '').trim();
    const grnRemarks = baseRemarks
      ? `${baseRemarks} | Avg Cost: ₹${weightedAvgPrice.toFixed(2)}`
      : `Avg Cost: ₹${weightedAvgPrice.toFixed(2)}`;

    await conn.query(
      `INSERT INTO inv_transactions (
        id, company_id, txn_code, product_id, sku_code, product_name, uom,
        warehouse_id, warehouse_name, bin_code, txn_type, quantity_changed,
        running_balance, unit_cost, reference_doc_no, supplier_or_department, requested_by, remarks
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'INWARD_GRN', ?, ?, ?, ?, ?, ?, ?)`,
      [
        `TXN-${Date.now()}`,
        companyId,
        `TXN-${Math.floor(9000 + Math.random() * 999)}`,
        prod.id,
        prod.sku_code,
        prod.product_name,
        prod.uom,
        body.warehouse_id || prod.warehouse_id || '',
        body.warehouse_name || prod.warehouse_name || '',
        body.bin_code || prod.bin_code || '',
        qty,
        newStock,
        incomingCost,
        body.reference_doc_no || '',
        body.supplier_name || 'Vendor',
        body.received_by || 'Store Staff',
        grnRemarks,
      ]
    );

    await conn.commit();
    return { newStock, weightedAvgPrice };
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}

async function issueMaterialOutward(companyId, body) {
  const qty = Number(body.qty_to_issue || 0);
  if (qty <= 0) throw createHttpError(400, 'Issue quantity must be greater than zero.');

  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();

    const [prods] = await conn.query(
      'SELECT * FROM inv_products WHERE id = ? AND company_id = ? FOR UPDATE',
      [body.product_id, companyId]
    );
    if (prods.length === 0) throw createHttpError(404, 'Product not found.');

    const prod = prods[0];
    if (qty > Number(prod.current_stock)) {
      throw createHttpError(
        400,
        `Insufficient stock! Available: ${prod.current_stock} ${prod.uom}, Requested: ${qty} ${prod.uom}.`
      );
    }

    const newStock = Number(prod.current_stock) - qty;
    await conn.query(
      'UPDATE inv_products SET current_stock = ? WHERE id = ? AND company_id = ?',
      [newStock, prod.id, companyId]
    );

    await conn.query(
      `INSERT INTO inv_transactions (
        id, company_id, txn_code, product_id, sku_code, product_name, uom,
        warehouse_id, warehouse_name, bin_code, txn_type, quantity_changed,
        running_balance, unit_cost, reference_doc_no, supplier_or_department, requested_by, remarks
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'MATERIAL_ISSUE', ?, ?, ?, ?, ?, ?, ?)`,
      [
        `TXN-${Date.now()}`,
        companyId,
        `TXN-${Math.floor(9000 + Math.random() * 999)}`,
        prod.id,
        prod.sku_code,
        prod.product_name,
        prod.uom,
        prod.warehouse_id || '',
        prod.warehouse_name || '',
        prod.bin_code || '',
        -qty,
        newStock,
        Number(prod.purchase_price),
        body.issue_slip_no || '',
        body.department || 'General Dispatch',
        body.requested_by || 'Store Staff',
        body.remarks || '',
      ]
    );

    await conn.commit();
    return { newStock };
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}

async function recordAdjustment(companyId, body) {
  const delta = Number(body.qty_delta || 0);
  if (delta === 0) throw createHttpError(400, 'Adjustment quantity must not be zero.');

  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();

    const [prods] = await conn.query(
      'SELECT * FROM inv_products WHERE id = ? AND company_id = ? FOR UPDATE',
      [body.product_id, companyId]
    );
    if (prods.length === 0) throw createHttpError(404, 'Product not found.');

    const prod = prods[0];
    const newStock = Number(prod.current_stock) + delta;
    if (newStock < 0) {
      throw createHttpError(
        400,
        `Insufficient stock! Available: ${prod.current_stock} ${prod.uom}.`
      );
    }

    await conn.query(
      'UPDATE inv_products SET current_stock = ? WHERE id = ? AND company_id = ?',
      [newStock, prod.id, companyId]
    );

    const voucher = (body.voucher_no || `ADJ-${new Date().getFullYear()}-${Date.now().toString().slice(-4)}`).trim();
    await conn.query(
      `INSERT INTO inv_transactions (
        id, company_id, txn_code, product_id, sku_code, product_name, uom,
        warehouse_id, warehouse_name, bin_code, txn_type, quantity_changed,
        running_balance, unit_cost, reference_doc_no, supplier_or_department, requested_by, remarks
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ADJUSTMENT', ?, ?, ?, ?, ?, ?, ?)`,
      [
        `TXN-ADJ-${Date.now()}`,
        companyId,
        voucher,
        prod.id,
        prod.sku_code,
        prod.product_name,
        prod.uom,
        prod.warehouse_id || '',
        prod.warehouse_name || '',
        prod.bin_code || '',
        delta,
        newStock,
        Number(prod.purchase_price),
        voucher,
        body.reason_type || 'Adjustment',
        body.reported_by || 'Store Staff',
        body.remarks || '',
      ]
    );

    await conn.commit();
    return { message: `${body.reason_type || 'Adjustment'} posted for ${prod.skuCode || prod.sku_code}. Stock: ${newStock} ${prod.uom}` };
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}

async function recordProjectReturn(companyId, body) {
  const good = Number(body.good_qty || 0);
  const dmg = Number(body.damaged_qty || 0);
  if (good < 0 || dmg < 0 || (good === 0 && dmg === 0)) {
    throw createHttpError(400, 'Enter valid Good or Damaged quantity.');
  }

  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();

    const [prods] = await conn.query(
      'SELECT * FROM inv_products WHERE id = ? AND company_id = ? FOR UPDATE',
      [body.product_id, companyId]
    );
    if (prods.length === 0) throw createHttpError(404, 'Product not found.');

    const prod = prods[0];
    const newBalance = Number(prod.current_stock) + good;
    const resolvedVoucher = (body.voucher_no || '').trim() || `ADJ-${new Date().getFullYear()}-${Date.now().toString().slice(-4)}`;
    const returnedBy = (body.returned_by || 'Store Staff').trim();
    const projectName = (body.project_name || '').trim();
    const remarks = (body.remarks || '').trim();

    await conn.query(
      'UPDATE inv_products SET current_stock = ? WHERE id = ? AND company_id = ?',
      [newBalance, prod.id, companyId]
    );

    const details = [
      'Project Return',
      `Good: ${good} ${prod.uom}`,
      `Damaged: ${dmg} ${prod.uom}`,
      projectName ? `Project: ${projectName}` : '',
      remarks,
    ].filter(Boolean).join(' | ');

    await conn.query(
      `INSERT INTO inv_transactions (
        id, company_id, txn_code, product_id, sku_code, product_name, uom,
        warehouse_id, warehouse_name, bin_code, txn_type, quantity_changed,
        running_balance, unit_cost, reference_doc_no, supplier_or_department, requested_by, remarks
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ADJUSTMENT', ?, ?, ?, ?, 'Project Return', ?, ?)`,
      [
        `TXN-RET-${Date.now()}`, companyId, resolvedVoucher, prod.id, prod.sku_code,
        prod.product_name, prod.uom, prod.warehouse_id || '', prod.warehouse_name || '',
        prod.bin_code || '', good, newBalance, Number(prod.purchase_price),
        resolvedVoucher, returnedBy, details,
      ]
    );

    if (dmg > 0) {
      await conn.query(
        `INSERT INTO inv_transactions (
          id, company_id, txn_code, product_id, sku_code, product_name, uom,
          warehouse_id, warehouse_name, bin_code, txn_type, quantity_changed,
          running_balance, unit_cost, reference_doc_no, supplier_or_department, requested_by, remarks
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ADJUSTMENT', 0, ?, ?, ?, 'Damage / Scrap', ?, ?)`,
        [
          `TXN-DMG-${Date.now() + 1}`, companyId, `${resolvedVoucher}-DMG`, prod.id, prod.sku_code,
          prod.product_name, prod.uom, prod.warehouse_id || '', prod.warehouse_name || '',
          prod.bin_code || '', newBalance, Number(prod.purchase_price),
          resolvedVoucher, returnedBy,
          ['Damaged on Project Return', `Damaged Qty: -${dmg} ${prod.uom}`, projectName ? `Project: ${projectName}` : '', remarks].filter(Boolean).join(' | '),
        ]
      );
    }

    if (body.project_id) {
      const projRemarks = [dmg > 0 ? `Damaged: ${dmg} ${prod.uom}` : '', remarks].filter(Boolean).join(' | ');
      await conn.query(
        `INSERT INTO inv_project_material_logs (
          id, company_id, txn_no, project_id, type, product_id, sku_code,
          product_name, uom, quantity, unit_cost, handled_by, log_date, remarks
        ) VALUES (?, ?, ?, ?, 'projectReturn', ?, ?, ?, ?, ?, ?, ?, NOW(), ?)`,
        [
          `plog_${Date.now()}`, companyId, resolvedVoucher, body.project_id, prod.id,
          prod.sku_code, prod.product_name, prod.uom, good, Number(prod.purchase_price),
          returnedBy, projRemarks,
        ]
      );
    }

    await conn.commit();
    return {
      message: `Return posted: +${good} ${prod.uom} added to stock, ${dmg} ${prod.uom} logged as damaged. Stock: ${newBalance} ${prod.uom}`,
    };
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}

// ============================================================================
// 5. PRODUCT REQUESTS & ATOMIC STOCK APPROVAL WORKFLOW
// ============================================================================
async function saveProductRequest(companyId, r) {
  await db.query(
    `INSERT INTO inv_product_requests (
      id, company_id, request_no, product_id, sku_code, product_name, category,
      warehouse_id, warehouse_name, bin_code, requested_qty, uom,
      estimated_unit_price, priority, status, requested_by, required_by_date, remarks, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON DUPLICATE KEY UPDATE status=VALUES(status), remarks=VALUES(remarks)`,
    [
      r.id || `REQ-${Date.now()}`,
      companyId,
      r.request_no,
      r.product_id,
      r.sku_code,
      r.product_name,
      r.category || 'Raw Material',
      r.warehouse_id || '',
      r.warehouse_name || '',
      r.bin_code || '',
      Number(r.requested_qty || 1),
      r.uom || 'Pcs',
      Number(r.estimated_unit_price || 0),
      r.priority || 'normal',
      r.status || 'pending',
      r.requested_by || 'Store Lead',
      toSqlDate(r.required_by_date) || toSqlDate(new Date()),
      r.remarks || '',
      toSqlDate(r.created_at) || toSqlDate(new Date()),
    ]
  );
}

async function updateProductRequestStatus(companyId, id, status) {
  await db.query(
    'UPDATE inv_product_requests SET status = ? WHERE id = ? AND company_id = ?',
    [status || 'pending', id, companyId]
  );
}

async function saveStockRequest(companyId, r) {
  await db.query(
    `INSERT INTO inv_stock_requests (
      id, company_id, voucher_no, type, product_id, sku_code, product_name, category,
      uom, warehouse_id, warehouse_name, bin_code, quantity, good_qty, damaged_qty,
      unit_cost, priority, required_by_date, party_or_dept, requested_by,
      project_id, project_name, remarks, status, rejection_reason, forwarded_pr_no, created_at, actioned_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON DUPLICATE KEY UPDATE
      status=VALUES(status), rejection_reason=VALUES(rejection_reason),
      forwarded_pr_no=VALUES(forwarded_pr_no), actioned_at=VALUES(actioned_at)`,
    [
      r.id || `SREQ-${Date.now()}`,
      companyId,
      r.voucher_no,
      r.type,
      r.product_id || null,
      r.sku_code || 'NEW-ITEM',
      r.product_name,
      r.category || 'Raw Material',
      r.uom || 'Pcs',
      r.warehouse_id || '',
      r.warehouse_name || '',
      r.bin_code || '',
      Number(r.quantity || 0),
      Number(r.good_qty || 0),
      Number(r.damaged_qty || 0),
      Number(r.unit_cost || 0),
      r.priority || 'normal',
      toSqlDate(r.required_by_date),
      r.party_or_dept || '',
      r.requested_by || 'Staff',
      r.project_id || null,
      r.project_name || '',
      r.remarks || '',
      r.status || 'pending',
      r.rejection_reason || '',
      r.forwarded_pr_no || null,
      toSqlDate(r.created_at) || toSqlDate(new Date()),
      toSqlDate(r.actioned_at),
    ]
  );
}

async function forwardMaterialRequestToPurchase(companyId, id, body) {
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();

    const [rows] = await conn.query(
      'SELECT * FROM inv_stock_requests WHERE id = ? AND company_id = ? FOR UPDATE',
      [id, companyId]
    );
    if (rows.length === 0) throw createHttpError(404, 'Request not found.');

    const r = rows[0];
    if (r.type !== 'materialRequest' || r.status !== 'pending') {
      throw createHttpError(400, 'Request cannot be forwarded.');
    }

    const [[{ cnt }]] = await conn.query(
      'SELECT COUNT(*) AS cnt FROM inv_product_requests WHERE company_id = ?',
      [companyId]
    );
    const prNo = `PR-${new Date().getFullYear()}-${String(101 + Number(cnt)).padStart(3, '0')}`;

    const finalQty = Math.max(1, Number(body.updated_qty ?? r.quantity));
    const finalPrice = Math.max(0, Number(body.updated_unit_price ?? r.unit_cost));
    const finalPriority = body.updated_priority || r.priority || 'normal';
    const mgrNote = (body.manager_note || '').trim();

    const noteParts = [
      `Ref: ${r.voucher_no}`,
      r.project_name ? `Project: ${r.project_name}` : '',
      r.party_or_dept ? `Dept: ${r.party_or_dept}` : '',
      r.remarks || '',
      mgrNote ? `Inv Mgr: ${mgrNote}` : '',
    ].filter(Boolean).join(' | ');

    await conn.query(
      `INSERT INTO inv_product_requests (
        id, company_id, request_no, product_id, sku_code, product_name, category,
        warehouse_id, warehouse_name, bin_code, requested_qty, uom,
        estimated_unit_price, priority, status, requested_by, required_by_date, remarks
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)`,
      [
        `REQ-${Date.now()}`, companyId, prNo, r.product_id || `NEW-${Date.now()}`,
        r.sku_code, r.product_name, r.category || 'Raw Material',
        r.warehouse_id || '', r.warehouse_name || '', r.bin_code || '',
        finalQty, r.uom || 'Pcs', finalPrice, finalPriority,
        `${r.requested_by} (via Inventory Mgr)`,
        toSqlDate(r.required_by_date) || toSqlDate(new Date(Date.now() + 7 * 86400000)),
        noteParts,
      ]
    );

    const updatedRemarks = mgrNote
      ? (r.remarks ? `${r.remarks} | Mgr: ${mgrNote}` : `Mgr: ${mgrNote}`)
      : r.remarks;

    await conn.query(
      `UPDATE inv_stock_requests
       SET quantity = ?, unit_cost = ?, priority = ?, remarks = ?,
           status = 'approved', forwarded_pr_no = ?, actioned_at = NOW()
       WHERE id = ? AND company_id = ?`,
      [finalQty, finalPrice, finalPriority, updatedRemarks, prNo, id, companyId]
    );

    await conn.commit();
    return {
      forwarded_pr_no: prNo,
      message: `Forwarded ${r.voucher_no} (${r.product_name}) to Purchase Module as ${prNo}.`,
    };
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}

async function approveStockRequest(companyId, id, body) {
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();

    const [rows] = await conn.query(
      'SELECT * FROM inv_stock_requests WHERE id = ? AND company_id = ? FOR UPDATE',
      [id, companyId]
    );
    if (rows.length === 0) throw createHttpError(404, 'Request not found.');

    const r = rows[0];
    if (r.status !== 'pending') {
      throw createHttpError(400, `Request is already ${r.status}.`);
    }
    if (r.type === 'materialRequest') {
      await conn.rollback();
      conn.release();
      return forwardMaterialRequestToPurchase(companyId, id, body);
    }

    const [prods] = await conn.query(
      'SELECT * FROM inv_products WHERE id = ? AND company_id = ? FOR UPDATE',
      [r.product_id, companyId]
    );
    if (prods.length === 0) throw createHttpError(404, `Product ${r.sku_code} not found.`);

    const prod = prods[0];
    let newStock = Number(prod.current_stock);
    let msg = '';

    if (r.type === 'materialIssue') {
      if (Number(r.quantity) > newStock) {
        throw createHttpError(
          400,
          `Insufficient stock! Available: ${newStock} ${prod.uom}, Requested: ${r.quantity} ${prod.uom}.`
        );
      }
      newStock -= Number(r.quantity);
      const remarks = r.project_name
        ? (r.remarks ? `Project: ${r.project_name} | ${r.remarks}` : `Project: ${r.project_name}`)
        : (r.remarks || '');

      await conn.query('UPDATE inv_products SET current_stock = ? WHERE id = ? AND company_id = ?', [newStock, prod.id, companyId]);
      await conn.query(
        `INSERT INTO inv_transactions (
          id, company_id, txn_code, product_id, sku_code, product_name, uom,
          warehouse_id, warehouse_name, bin_code, txn_type, quantity_changed,
          running_balance, unit_cost, reference_doc_no, supplier_or_department, requested_by, remarks
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'MATERIAL_ISSUE', ?, ?, ?, ?, ?, ?, ?)`,
        [
          `TXN-${Date.now()}`, companyId, `TXN-${Math.floor(9000 + Math.random() * 999)}`,
          prod.id, prod.sku_code, prod.product_name, prod.uom,
          prod.warehouse_id || '', prod.warehouse_name || '', prod.bin_code || '',
          -Number(r.quantity), newStock, Number(prod.purchase_price),
          r.voucher_no, r.party_or_dept || 'General Dispatch', r.requested_by, remarks,
        ]
      );

      if (r.project_id) {
        await conn.query(
          `INSERT INTO inv_project_material_logs (
            id, company_id, txn_no, project_id, type, product_id, sku_code,
            product_name, uom, quantity, unit_cost, handled_by, log_date, remarks
          ) VALUES (?, ?, ?, ?, 'materialIssue', ?, ?, ?, ?, ?, ?, ?, NOW(), ?)`,
          [
            `plog_${Date.now()}`, companyId, r.voucher_no, r.project_id, prod.id,
            prod.sku_code, prod.product_name, prod.uom, Number(r.quantity),
            Number(prod.purchase_price), r.requested_by, r.remarks || '',
          ]
        );
      }
      msg = `Approved ${r.voucher_no}: Dispatched ${r.quantity} ${prod.uom}.`;
    } else if (r.type === 'damageAdjustment') {
      if (Number(r.quantity) > newStock) {
        throw createHttpError(400, 'Insufficient stock for damage deduction.');
      }
      newStock -= Number(r.quantity);
      await conn.query('UPDATE inv_products SET current_stock = ? WHERE id = ? AND company_id = ?', [newStock, prod.id, companyId]);
      await conn.query(
        `INSERT INTO inv_transactions (
          id, company_id, txn_code, product_id, sku_code, product_name, uom,
          warehouse_id, warehouse_name, bin_code, txn_type, quantity_changed,
          running_balance, unit_cost, reference_doc_no, supplier_or_department, requested_by, remarks
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ADJUSTMENT', ?, ?, ?, ?, 'Damage / Scrap', ?, ?)`,
        [
          `TXN-ADJ-${Date.now()}`, companyId, r.voucher_no, prod.id, prod.sku_code,
          prod.product_name, prod.uom, prod.warehouse_id || '', prod.warehouse_name || '',
          prod.bin_code || '', -Number(r.quantity), newStock, Number(prod.purchase_price),
          r.voucher_no, r.requested_by, `Damage / Scrap | ${r.remarks || ''}`,
        ]
      );
      msg = `Approved ${r.voucher_no}: Deducted ${r.quantity} ${prod.uom} as damaged.`;
    } else if (r.type === 'projectReturn') {
      const good = Number(r.good_qty || 0);
      const dmg = Number(r.damaged_qty || 0);
      newStock += good;

      await conn.query('UPDATE inv_products SET current_stock = ? WHERE id = ? AND company_id = ?', [newStock, prod.id, companyId]);

      const details = [
        'Project Return',
        `Good: ${good} ${prod.uom}`,
        `Damaged: ${dmg} ${prod.uom}`,
        r.project_name ? `Project: ${r.project_name}` : '',
        r.remarks || '',
      ].filter(Boolean).join(' | ');

      await conn.query(
        `INSERT INTO inv_transactions (
          id, company_id, txn_code, product_id, sku_code, product_name, uom,
          warehouse_id, warehouse_name, bin_code, txn_type, quantity_changed,
          running_balance, unit_cost, reference_doc_no, supplier_or_department, requested_by, remarks
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ADJUSTMENT', ?, ?, ?, ?, 'Project Return', ?, ?)`,
        [
          `TXN-RET-${Date.now()}`, companyId, r.voucher_no, prod.id, prod.sku_code,
          prod.product_name, prod.uom, prod.warehouse_id || '', prod.warehouse_name || '',
          prod.bin_code || '', good, newStock, Number(prod.purchase_price),
          r.voucher_no, r.requested_by, details,
        ]
      );

      if (dmg > 0) {
        await conn.query(
          `INSERT INTO inv_transactions (
            id, company_id, txn_code, product_id, sku_code, product_name, uom,
            warehouse_id, warehouse_name, bin_code, txn_type, quantity_changed,
            running_balance, unit_cost, reference_doc_no, supplier_or_department, requested_by, remarks
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ADJUSTMENT', 0, ?, ?, ?, 'Damage / Scrap', ?, ?)`,
          [
            `TXN-DMG-${Date.now() + 1}`, companyId, `${r.voucher_no}-DMG`, prod.id, prod.sku_code,
            prod.product_name, prod.uom, prod.warehouse_id || '', prod.warehouse_name || '',
            prod.bin_code || '', newStock, Number(prod.purchase_price),
            r.voucher_no, r.requested_by, `Damaged on Project Return | Damaged Qty: -${dmg} ${prod.uom}`,
          ]
        );
      }

      if (r.project_id) {
        const projRemarks = [dmg > 0 ? `Damaged: ${dmg} ${prod.uom}` : '', r.remarks || ''].filter(Boolean).join(' | ');
        await conn.query(
          `INSERT INTO inv_project_material_logs (
            id, company_id, txn_no, project_id, type, product_id, sku_code,
            product_name, uom, quantity, unit_cost, handled_by, log_date, remarks
          ) VALUES (?, ?, ?, ?, 'projectReturn', ?, ?, ?, ?, ?, ?, ?, NOW(), ?)`,
          [
            `plog_${Date.now()}`, companyId, r.voucher_no, r.project_id, prod.id,
            prod.sku_code, prod.product_name, prod.uom, good, Number(prod.purchase_price),
            r.requested_by, projRemarks,
          ]
        );
      }
      msg = `Approved ${r.voucher_no}: +${good} ${prod.uom} returned to stock.`;
    }

    await conn.query(
      "UPDATE inv_stock_requests SET status = 'approved', actioned_at = NOW() WHERE id = ? AND company_id = ?",
      [id, companyId]
    );

    await conn.commit();
    return { message: msg };
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}

async function rejectStockRequest(companyId, id, reason = '') {
  const [result] = await db.query(
    `UPDATE inv_stock_requests
     SET status = 'rejected', rejection_reason = ?, actioned_at = NOW()
     WHERE id = ? AND company_id = ? AND status = 'pending'`,
    [String(reason).trim(), id, companyId]
  );
  if (result.affectedRows === 0) {
    throw createHttpError(400, 'Request not found or already actioned.');
  }
  return { message: 'Request rejected. Inventory stock unchanged.' };
}

// ============================================================================
// 6. PROJECTS & SERVER-SIDE PROJECT EXCEL IMPORT
// ============================================================================
async function saveProject(companyId, p) {
  await db.query(
    `INSERT INTO inv_projects (id, company_id, project_code, name, client_or_site, manager_name, start_date, status, remarks)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE name=VALUES(name), client_or_site=VALUES(client_or_site), manager_name=VALUES(manager_name), status=VALUES(status), remarks=VALUES(remarks)`,
    [
      p.id || `prj_${Date.now()}`,
      companyId,
      p.project_code,
      p.name,
      p.client_or_site || '',
      p.manager_name || '',
      toSqlDate(p.start_date) || toSqlDate(new Date()),
      p.status || 'active',
      p.remarks || '',
    ]
  );
}

async function updateProjectStatus(companyId, id, status) {
  await db.query(
    'UPDATE inv_projects SET status = ? WHERE id = ? AND company_id = ?',
    [status || 'active', id, companyId]
  );
}

async function saveProjectLog(companyId, l) {
  await db.query(
    `INSERT INTO inv_project_material_logs (
      id, company_id, txn_no, project_id, type, product_id, sku_code,
      product_name, uom, quantity, unit_cost, handled_by, log_date, remarks
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON DUPLICATE KEY UPDATE quantity=VALUES(quantity), remarks=VALUES(remarks)`,
    [
      l.id || `plog_${Date.now()}`,
      companyId,
      l.txn_no,
      l.project_id,
      l.type || 'materialIssue',
      l.product_id || null,
      l.sku_code,
      l.product_name,
      l.uom || 'Pcs',
      Number(l.quantity || 0),
      Number(l.unit_cost || 0),
      l.handled_by || '',
      toSqlDate(l.date || l.log_date) || toSqlDate(new Date()),
      l.remarks || '',
    ]
  );
}

async function importProjectsExcel(companyId, { fileBase64, fileName = 'projects.xlsx' }) {
  if (!fileBase64) throw createHttpError(400, 'Missing fileBase64 payload.');

  const workbook = XLSX.read(Buffer.from(fileBase64, 'base64'), { type: 'buffer' });
  if (!workbook.SheetNames.length) {
    throw createHttpError(400, `No sheets found in "${fileName}".`);
  }

  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();

    const [existingProjects] = await conn.query('SELECT * FROM inv_projects WHERE company_id = ?', [companyId]);
    const [existingLogs] = await conn.query('SELECT txn_no FROM inv_project_material_logs WHERE company_id = ?', [companyId]);
    const [existingProds] = await conn.query('SELECT id, sku_code, product_name FROM inv_products WHERE company_id = ?', [companyId]);

    const projectByKey = new Map(existingProjects.map((p) => [p.name.trim().toLowerCase(), p]));
    const existingSlips = new Set(existingLogs.map((l) => l.txn_no.trim().toLowerCase()));
    const prodByName = new Map(existingProds.map((p) => [p.product_name.trim().toLowerCase(), p]));

    let seq = 101 + existingProjects.length;
    let projectsCreated = 0;
    let itemsLogged = 0;
    let rowSeq = 0;
    const year = new Date().getFullYear();

    for (const sheetName of workbook.SheetNames) {
      const rows = XLSX.utils.sheet_to_json(workbook.Sheets[sheetName], { header: 1, raw: false, defval: '' });
      let colSr = 0, colEmp = 1, colDesc = 2, colProj = 3, colDate = 4, colQty = 5, colRate = 6, colVal = 7;

      for (const rawRow of rows.slice(0, 5000)) {
        const cells = rawRow.map((c) => (c == null ? '' : String(c).trim()));
        if (cells.every((v) => !v)) continue;

        const isHeader = cells.some((c) => ['sr. no', 'sr no', 'description', 'project name', 'employee name'].includes(c.toLowerCase()));
        if (isHeader) {
          cells.forEach((hRaw, idx) => {
            const h = hRaw.toLowerCase();
            if (h === 'sr. no' || h === 'sr no' || h === 'sr.#') colSr = idx;
            else if (h.includes('employee') || h === 'name') colEmp = idx;
            else if (h.includes('description') || h.includes('item') || h.includes('material') || h.includes('product')) colDesc = idx;
            else if (h.includes('project')) colProj = idx;
            else if (h.includes('date')) colDate = idx;
            else if (h.includes('qty') || h.includes('quantity')) colQty = idx;
            else if (h.includes('rate') || h.includes('price')) colRate = idx;
            else if (h.includes('value') || h.includes('amount')) colVal = idx;
          });
          continue;
        }

        const descRaw = cells[colDesc] || '';
        const descLower = descRaw.toLowerCase();
        if (!descRaw || descLower === 'total' || descLower === 'grand total' || descLower.startsWith('material issue')) continue;

        rowSeq++;
        const projName = (cells[colProj] || '').trim() || 'General Purpose';
        const projKey = projName.toLowerCase();
        const empName = (cells[colEmp] || '').trim() || 'Store Staff';
        const issueDateSql = parseExcelDateSql(cells[colDate], true);

        const qtyMatch = (cells[colQty] || '').match(/^([0-9]+(?:\.[0-9]+)?)\s*([a-zA-Z]*)$/);
        const qty = Math.max(1, parseExcelInt(qtyMatch ? qtyMatch[1] : cells[colQty], 1));
        const uom = qtyMatch && qtyMatch[2] ? qtyMatch[2].toLowerCase() : 'Pcs';

        const rate = parseExcelDouble(cells[colRate], 0);
        const explicitVal = parseExcelDouble(cells[colVal], 0);
        const unitCost = explicitVal > 0 ? explicitVal / qty : rate;

        let project = projectByKey.get(projKey);
        if (!project) {
          project = {
            id: `prj_${Date.now()}_${rowSeq}`,
            project_code: `PRJ-${year}-${seq++}`,
            name: projName,
          };
          await conn.query(
            `INSERT INTO inv_projects (id, company_id, project_code, name, client_or_site, manager_name, start_date, status, remarks)
             VALUES (?, ?, ?, ?, 'R&D / Production Lab', ?, ?, 'active', ?)`,
            [project.id, companyId, project.project_code, projName, empName, issueDateSql, `Imported from ${fileName}`]
          );
          projectByKey.set(projKey, project);
          projectsCreated++;
        }

        const cleanSr = (cells[colSr] || '').replace(/\.0+$/, '').trim();
        const slipNo = cleanSr ? `ISS-SR-${cleanSr}` : `ISS-IMP-${rowSeq}`;
        if (existingSlips.has(slipNo.toLowerCase())) continue;

        const matchedProd = prodByName.get(descLower);
        const skuCode = matchedProd
          ? matchedProd.sku_code
          : (cleanSr ? `SR-${cleanSr.padStart(3, '0')}` : `IMP-${String(rowSeq).padStart(3, '0')}`);

        await conn.query(
          `INSERT INTO inv_project_material_logs (
            id, company_id, txn_no, project_id, type, product_id, sku_code,
            product_name, uom, quantity, unit_cost, handled_by, log_date, remarks
          ) VALUES (?, ?, ?, ?, 'materialIssue', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            `plog_${Date.now()}_${rowSeq}`, companyId, slipNo, project.id,
            matchedProd ? matchedProd.id : `imp_prod_${rowSeq}`,
            skuCode, descRaw, uom, qty, unitCost, empName, issueDateSql,
            `Imported from ${fileName} (${sheetName})`,
          ]
        );
        existingSlips.add(slipNo.toLowerCase());
        itemsLogged++;
      }
    }

    await conn.commit();
    return {
      projectsCreated,
      itemsLogged,
      message: `Imported ${projectsCreated} project(s) with ${itemsLogged} issued item(s) from "${fileName}".`,
    };
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}

// ============================================================================
// 7. SERVER-SIDE INVENTORY EXCEL IMPORT (STANDARD + STOCK REGISTER)
// ============================================================================
async function importInventoryExcel(companyId, { fileBase64, fileName = 'inventory.xlsx', overwrite = false }) {
  if (!fileBase64) throw createHttpError(400, 'Missing fileBase64 payload.');

  const buffer = Buffer.from(fileBase64, 'base64');
  if (buffer.length < 4 || buffer[0] !== 0x50 || buffer[1] !== 0x4b) {
    throw createHttpError(400, `Wrong file format! "${fileName}" is not a valid .xlsx Excel file.`);
  }

  const conn = await db.getConnection();
  try {
    const marker = `imported from ${fileName.trim().toLowerCase()}`;
    const [dupTxns] = await conn.query(
      'SELECT id FROM inv_transactions WHERE company_id = ? AND LOWER(remarks) LIKE ? LIMIT 1',
      [companyId, `%${marker}%`]
    );
    const [dupCats] = await conn.query(
      'SELECT id FROM inv_categories WHERE company_id = ? AND LOWER(description) LIKE ? LIMIT 1',
      [companyId, `%${marker}%`]
    );

    const alreadyImported = dupTxns.length > 0 || dupCats.length > 0;
    if (alreadyImported && !overwrite) {
      throw createHttpError(409, `File "${fileName}" is already imported. Confirm overwrite to re-import.`, { isDuplicate: true });
    }

    let workbook;
    try {
      workbook = XLSX.read(buffer, { type: 'buffer' });
    } catch {
      throw createHttpError(400, `Wrong file format! Unable to read "${fileName}" as a valid .xlsx file.`);
    }

    if (!workbook.SheetNames.length) {
      throw createHttpError(400, `No readable sheets found in "${fileName}".`);
    }

    await conn.beginTransaction();

    if (alreadyImported && overwrite) {
      await conn.query(
        'DELETE FROM inv_transactions WHERE company_id = ? AND LOWER(remarks) LIKE ?',
        [companyId, `%${marker}%`]
      );
    }

    const [dbCats] = await conn.query('SELECT * FROM inv_categories WHERE company_id = ?', [companyId]);
    const [dbSubs] = await conn.query('SELECT * FROM inv_sub_categories WHERE company_id = ?', [companyId]);
    const [dbWhs] = await conn.query('SELECT * FROM inv_warehouses WHERE company_id = ?', [companyId]);
    const [dbBins] = await conn.query('SELECT * FROM inv_bins WHERE company_id = ?', [companyId]);
    const [dbProds] = await conn.query('SELECT * FROM inv_products WHERE company_id = ?', [companyId]);

    const catMap = new Map(dbCats.map((c) => [c.name.trim().toLowerCase(), c]));
    const subSet = new Set(dbSubs.map((s) => `${s.category_name.trim().toLowerCase()}||${s.sub_category_name.trim().toLowerCase()}`));
    const whMap = new Map(dbWhs.map((w) => [w.name.trim().toLowerCase(), w]));
    const binByWh = new Map();
    for (const b of dbBins) {
      if (!binByWh.has(b.warehouse_id)) binByWh.set(b.warehouse_id, []);
      binByWh.get(b.warehouse_id).push(b);
    }
    const prodBySku = new Map(dbProds.map((p) => [p.sku_code.trim().toLowerCase(), p]));

    let categoriesAdded = 0, subCategoriesAdded = 0, warehousesAdded = 0, binsAdded = 0;
    let productsAdded = 0, productsUpdated = 0, transactionsAdded = 0;
    const skippedRows = [];
    const baseStamp = Date.now();
    let seq = 0;

    const ensureCategoryAndSub = async (catName, subName, tag) => {
      const cleanCat = (catName || '').trim();
      const cleanSub = (subName || '').trim() || 'General';
      if (!cleanCat) return;

      const catKey = cleanCat.toLowerCase();
      if (!catMap.has(catKey)) {
        const newCat = {
          id: `CAT-${tag}`,
          category_code: `CAT-${String(catMap.size + 1).padStart(2, '0')}`,
          name: cleanCat,
          description: `Imported from ${fileName}`,
          status: 'Active',
        };
        await conn.query(
          'INSERT INTO inv_categories (id, company_id, category_code, name, description, status) VALUES (?, ?, ?, ?, ?, ?)',
          [newCat.id, companyId, newCat.category_code, newCat.name, newCat.description, newCat.status]
        );
        catMap.set(catKey, newCat);
        categoriesAdded++;
      }

      const subKey = `${catKey}||${cleanSub.toLowerCase()}`;
      if (!subSet.has(subKey)) {
        await conn.query(
          'INSERT IGNORE INTO inv_sub_categories (company_id, category_name, sub_category_name) VALUES (?, ?, ?)',
          [companyId, catMap.get(catKey).name, cleanSub]
        );
        subSet.add(subKey);
        subCategoriesAdded++;
      }
    };

    const ensureWarehouseAndBin = async (whName, rawBin, tag, meta = {}) => {
      const cleanWh = (whName || '').trim() || 'Raw Material Godown';
      const whKey = cleanWh.toLowerCase();

      if (!whMap.has(whKey)) {
        const slug = cleanWh.replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, 4) || 'WH';
        const newWh = {
          id: `WH-${tag}`,
          warehouse_code: (meta.code || '').trim() || `${slug}-${String(whMap.size + 1).padStart(2, '0')}`,
          name: cleanWh,
          type: (meta.type || '').trim() || 'Imported Godown',
          manager_name: (meta.manager || '').trim() || 'Store Supervisor',
          max_capacity: 2000,
          status: 'Active',
        };
        await conn.query(
          `INSERT INTO inv_warehouses (id, company_id, warehouse_code, name, type, manager_name, max_capacity, status)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [newWh.id, companyId, newWh.warehouse_code, newWh.name, newWh.type, newWh.manager_name, newWh.max_capacity, newWh.status]
        );
        whMap.set(whKey, newWh);
        binByWh.set(newWh.id, []);
        warehousesAdded++;
      }

      const wh = whMap.get(whKey);
      const groupedBin = normalizeBinGroup(rawBin);
      const whBins = binByWh.get(wh.id) || [];

      if (groupedBin && !looksLikeFormulaOrSummary(rawBin)) {
        let matched = whBins.find(
          (b) => normalizeBinGroup(`${b.zone_code}-${b.rack_code}-${b.bin_code}`).toLowerCase() === groupedBin.toLowerCase()
        );
        if (!matched) {
          const parts = groupedBin.split('-').map((s) => s.trim()).filter(Boolean);
          matched = {
            id: `BIN-${tag}`,
            warehouse_id: wh.id,
            zone_code: parts[0] || 'Z1',
            rack_code: parts[1] || 'R01',
            bin_code: parts.length > 2 ? parts.slice(2).join('-') : 'ALL',
            capacity_units: 500,
          };
          await conn.query(
            `INSERT INTO inv_bins (id, company_id, warehouse_id, zone_code, rack_code, bin_code, capacity_units)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
            [matched.id, companyId, wh.id, matched.zone_code, matched.rack_code, matched.bin_code, matched.capacity_units]
          );
          whBins.push(matched);
          binByWh.set(wh.id, whBins);
          binsAdded++;
        }
        return { wh, bin: matched };
      }

      return { wh, bin: whBins[0] || { id: '', bin_code: 'Z1-R01-B01' } };
    };

    const upsertProduct = async (p) => {
      const skuKey = p.sku_code.trim().toLowerCase();
      const existing = prodBySku.get(skuKey);
      const id = existing ? existing.id : p.id;

      await conn.query(
        `INSERT INTO inv_products (
          id, company_id, sku_code, product_name, category, sub_category, uom,
          warehouse_id, warehouse_name, bin_id, bin_code,
          purchase_price, selling_price, min_reorder_level, current_stock, expiry_date
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON DUPLICATE KEY UPDATE
          product_name=VALUES(product_name), category=VALUES(category), sub_category=VALUES(sub_category),
          uom=VALUES(uom), warehouse_id=VALUES(warehouse_id), warehouse_name=VALUES(warehouse_name),
          bin_id=VALUES(bin_id), bin_code=VALUES(bin_code),
          purchase_price=VALUES(purchase_price), selling_price=VALUES(selling_price),
          min_reorder_level=VALUES(min_reorder_level), current_stock=VALUES(current_stock),
          expiry_date=COALESCE(VALUES(expiry_date), expiry_date)`,
        [
          id, companyId, p.sku_code, p.product_name, p.category, p.sub_category, p.uom,
          p.warehouse_id, p.warehouse_name, p.bin_id, p.bin_code,
          p.purchase_price, p.selling_price, p.min_reorder_level, p.current_stock, p.expiry_date || null,
        ]
      );

      if (existing) productsUpdated++;
      else { prodBySku.set(skuKey, { ...p, id }); productsAdded++; }
      return id;
    };

    const insertTxn = async (t) => {
      const [exists] = await conn.query(
        'SELECT id FROM inv_transactions WHERE company_id = ? AND LOWER(txn_code) = LOWER(?) LIMIT 1',
        [companyId, t.txn_code]
      );
      if (exists.length > 0) return;

      await conn.query(
        `INSERT INTO inv_transactions (
          id, company_id, txn_code, product_id, sku_code, product_name, uom,
          warehouse_id, warehouse_name, bin_code, txn_type, quantity_changed,
          running_balance, unit_cost, reference_doc_no, supplier_or_department,
          requested_by, remarks, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          t.id, companyId, t.txn_code, t.product_id, t.sku_code, t.product_name, t.uom,
          t.warehouse_id, t.warehouse_name, t.bin_code, t.txn_type, t.quantity_changed,
          t.running_balance, t.unit_cost, t.reference_doc_no, t.supplier_or_department,
          t.requested_by, t.remarks, t.created_at,
        ]
      );
      transactionsAdded++;
    };

    const sheetPriority = (name) => {
      const l = name.trim().toLowerCase();
      if (l.includes('warehouse')) return 1;
      if (l === 'categories' || l.includes('categor')) return 2;
      if (l.includes('product') || l.includes('item')) return 3;
      if (l.includes('ledger') || l.includes('issue')) return 4;
      return 3;
    };

    const sheetEntries = workbook.SheetNames.map((name) => ({
      name,
      rows: XLSX.utils
        .sheet_to_json(workbook.Sheets[name], { header: 1, raw: false, defval: '' })
        .slice(0, 2000)
        .map((r) => r.slice(0, 260).map((c) => (c == null ? '' : String(c).trim()))),
    })).sort((a, b) => sheetPriority(a.name) - sheetPriority(b.name));

    const hasStandardProductSheet = sheetEntries.some((s) => {
      const l = s.name.trim().toLowerCase();
      return l.includes('product') || l.includes('item');
    });

    let matchedAnyValidSheet = false;

    for (const { name: sheetName, rows } of sheetEntries) {
      const sheetLower = sheetName.trim().toLowerCase();
      if (sheetLower.includes('summary') || !rows.length) continue;

      const isStockRegister =
        !hasStandardProductSheet &&
        rows.slice(0, 10).some((r) => r.slice(0, 30).some((c) => c.toLowerCase() === 'name of article'));

      if (isStockRegister) {
        matchedAnyValidSheet = true;
        const readResolved = (r, c, depth = 0) => {
          if (r < 0 || r >= rows.length || c < 0 || c >= rows[r].length) return '';
          const txt = rows[r][c].trim();
          if (depth < 3 && txt.startsWith('=')) {
            const m = txt.match(/^=\$?([A-Za-z]+)\$?(\d+)$/);
            if (m) return readResolved(parseInt(m[2], 10) - 1, colLettersToIndex(m[1]), depth + 1);
          }
          return txt;
        };

        const upperFile = fileName.toUpperCase();
        const titleA1 = readResolved(0, 0);
        const cleanedTitle = titleA1
          .replace(/life\s*pro/gi, '')
          .replace(/\bstock\b/gi, '')
          .replace(/\bregister\b/gi, '')
          .trim();

        let resolvedCategory = 'Raw Material', catPrefix = 'RM';
        if (upperFile.includes('-AS-') || cleanedTitle.toLowerCase().startsWith('assets')) {
          resolvedCategory = 'Assets'; catPrefix = 'AS';
        } else if (upperFile.includes('-FG-')) { resolvedCategory = 'Finished Goods'; catPrefix = 'FG'; }
        else if (upperFile.includes('-SP-')) { resolvedCategory = 'Spare Parts'; catPrefix = 'SP'; }
        else if (upperFile.includes('-PK-')) { resolvedCategory = 'Packaging'; catPrefix = 'PK'; }
        else if (cleanedTitle.includes(' - ')) {
          resolvedCategory = cleanedTitle.split(' - ')[0].trim();
          catPrefix = resolvedCategory.replace(/[^A-Za-z0-9]/g, '').toUpperCase().padEnd(2, 'X').slice(0, 2);
        }

        const resolvedSub =
          cleanedTitle.replace(new RegExp(`^${resolvedCategory}\\s*[-–:/]+\\s*`, 'i'), '').trim() ||
          fileName.replace(/\.xlsx$/i, '').split(/[-_\s]+/)[2] ||
          'General';
        const subPrefix = resolvedSub.replace(/[^A-Za-z0-9]/g, '').toUpperCase().padEnd(3, 'X').slice(0, 3);
        const fileWh = fileName.split('-')[0].trim().toUpperCase();
        const fallbackWh = fileWh && fileWh.length <= 12 ? fileWh : 'LPHC';

        const processedPages = new Set();
        let itemSeq = 0;

        for (let r = 0; r < Math.min(rows.length, 500); r++) {
          for (let c = 0; c < Math.min(rows[r].length, 260); c++) {
            if (readResolved(r, c).toLowerCase() !== 'name of article') continue;

            const pageLabel = r > 0 ? readResolved(r - 1, c) : '';
            const pageMatch = pageLabel.match(/(\d+)/);
            const pageInt = pageMatch ? parseInt(pageMatch[1], 10) : null;
            if (pageInt != null && processedPages.has(pageInt)) continue;

            let articleName = '';
            for (let dc = 1; dc <= 4; dc++) {
              const v = readResolved(r, c + dc);
              if (v && v !== '0' && !looksLikeFormulaOrSummary(v)) { articleName = v; break; }
            }
            if (!articleName) continue;

            if (pageInt != null) processedPages.add(pageInt);
            itemSeq++;
            const pageNum = pageInt != null ? String(pageInt) : String(itemSeq);

            let rawLoc = '';
            for (let dc = 1; dc <= 4; dc++) {
              const v = readResolved(r + 1, c + dc);
              if (v && v !== '0' && v.toLowerCase() !== 'location') { rawLoc = v; break; }
            }

            let whName = fallbackWh, binCode = 'GEN-R01-B01';
            if (rawLoc) {
              const parts = rawLoc.split('/').map((s) => s.trim()).filter(Boolean);
              if (parts.length) {
                whName = parts[0];
                if (parts.length > 1) binCode = parts.slice(1).join('-');
              }
            }

            const tag = `${baseStamp}_reg_${itemSeq}`;
            await ensureCategoryAndSub(resolvedCategory, resolvedSub, tag);
            const { wh, bin } = await ensureWarehouseAndBin(whName, binCode, tag, {
              type: 'Electronic Components & Raw Material',
            });

            let runningBal = 0, lastRate = 0;
            const txns = [];

            for (let rr = r + 4; rr < Math.min(rows.length, r + 56); rr++) {
              const dtRaw = readResolved(rr, c);
              const particulars = readResolved(rr, c + 1);
              const voucher = readResolved(rr, c + 2);
              const rateRaw = readResolved(rr, c + 3);
              const recRaw = readResolved(rr, c + 4);
              const issRaw = readResolved(rr, c + 5);

              if (
                dtRaw.toLowerCase().includes('back to index') ||
                particulars.toLowerCase().includes('closing value') ||
                dtRaw.toLowerCase().startsWith('page-') ||
                particulars.toLowerCase() === 'name of article'
              ) break;

              const rowRate = parseExcelDouble(rateRaw, 0);
              if (rowRate > 0) lastRate = rowRate;

              const recQty = parseExcelInt(recRaw, 0);
              const issQty = parseExcelInt(issRaw, 0);
              if (recQty <= 0 && issQty <= 0) continue;

              const dtSql = parseExcelDateSql(dtRaw, true);
              const cleanVch = !voucher || voucher === '-' ? `REG-P${pageNum}` : voucher;

              if (recQty > 0) {
                runningBal += recQty;
                txns.push({ isInward: true, dtSql, particulars: particulars || 'Stock Receipt', cleanVch, rate: lastRate, qty: recQty, bal: runningBal });
              }
              if (issQty > 0) {
                runningBal = Math.max(0, runningBal - issQty);
                txns.push({ isInward: false, dtSql, particulars: particulars || 'Material Issue', cleanVch, rate: lastRate, qty: issQty, bal: runningBal });
              }
            }

            const skuCode = `${catPrefix}-${subPrefix}-${pageNum.padStart(2, '0')}`;
            const prodId = await upsertProduct({
              id: `PRD-${tag}`, sku_code: skuCode, product_name: articleName,
              category: resolvedCategory, sub_category: resolvedSub, uom: 'Pcs',
              warehouse_id: wh.id, warehouse_name: wh.name, bin_id: bin.id, bin_code: binCode,
              purchase_price: lastRate, selling_price: lastRate > 0 ? Number((lastRate * 1.25).toFixed(2)) : 0,
              min_reorder_level: 10, current_stock: runningBal, expiry_date: null,
            });

            for (let tIdx = 0; tIdx < txns.length; tIdx++) {
              const t = txns[tIdx];
              await insertTxn({
                id: `TXN-${tag}_${tIdx}`,
                txn_code: `REG-${subPrefix}-P${pageNum}-${tIdx + 1}`,
                product_id: prodId, sku_code: skuCode, product_name: articleName, uom: 'Pcs',
                warehouse_id: wh.id, warehouse_name: wh.name, bin_code: binCode,
                txn_type: t.isInward ? 'INWARD_GRN' : 'MATERIAL_ISSUE',
                quantity_changed: t.isInward ? t.qty : -t.qty,
                running_balance: t.bal, unit_cost: t.rate,
                reference_doc_no: t.cleanVch, supplier_or_department: t.particulars,
                requested_by: t.isInward ? 'Store Receipt' : t.particulars,
                remarks: `Imported from ${fileName} (Page-${pageNum})`, created_at: t.dtSql,
              });
            }
          }
        }
        continue;
      }

      let headerRowIdx = -1, headers = [];
      for (let i = 0; i < rows.length; i++) {
        const cand = rows[i].map((c) => c.toLowerCase());
        const isHdr = cand.some((h) =>
          ['sku code', 'sku', 'item code', 'material code', 'product name', 'item name', 'material name', 'warehouse code', 'warehouse name', 'category', 'txn code'].includes(h)
        );
        if (isHdr) { headerRowIdx = i; headers = cand; matchedAnyValidSheet = true; break; }
      }
      if (headerRowIdx === -1) continue;

      for (let r = headerRowIdx + 1; r < rows.length; r++) {
        const row = rows[r];
        const rowMap = {};
        for (let c = 0; c < headers.length && c < row.length; c++) {
          if (headers[c] && !(headers[c] in rowMap)) rowMap[headers[c]] = row[c].trim();
        }
        if (Object.values(rowMap).every((v) => !v)) continue;

        seq++;
        const tag = `${baseStamp}_${seq}`;

        if (sheetLower === 'categories') {
          const catName = pickField(rowMap, ['category']);
          const subName = pickField(rowMap, ['sub-category', 'subcategory']);
          if (!catName || catName.toLowerCase() === 'category' || looksLikeFormulaOrSummary(catName)) continue;
          await ensureCategoryAndSub(catName, subName, tag);
          continue;
        }

        if (sheetLower.includes('warehouse')) {
          const whName = pickField(rowMap, ['warehouse name', 'warehouse']);
          if (!whName || looksLikeFormulaOrSummary(whName)) { skippedRows.push(`${sheetName} (Row ${r + 1})`); continue; }
          const meta = {
            code: pickField(rowMap, ['warehouse code']),
            type: pickField(rowMap, ['type']),
            manager: pickField(rowMap, ['manager']),
          };
          const rawBins = pickField(rowMap, ['bin codes', 'bin code', 'rack bin', 'bin'])
            .split(',').map((s) => s.trim()).filter((s) => s && !looksLikeFormulaOrSummary(s));

          if (!rawBins.length) await ensureWarehouseAndBin(whName, '', tag, meta);
          else {
            for (let b = 0; b < rawBins.length; b++) {
              await ensureWarehouseAndBin(whName, rawBins[b], `${tag}_b${b}`, meta);
            }
          }
          continue;
        }

        if (sheetLower.includes('ledger') || sheetLower.includes('issue')) {
          const sku = pickField(rowMap, ['sku code', 'sku']);
          const prodName = pickField(rowMap, ['product name', 'product']);
          if (!sku || looksLikeFormulaOrSummary(prodName)) { skippedRows.push(`${sheetName} (Row ${r + 1})`); continue; }

          const txnCode = pickField(rowMap, ['txn code']) || `TXN-${9100 + transactionsAdded + seq}`;
          const typeRaw = pickField(rowMap, ['movement type', 'type']).toLowerCase();
          const qtyChanged = parseExcelInt(pickField(rowMap, ['qty changed', 'qty', 'quantity']), 0);
          let txnType = 'INWARD_GRN', signedQty = Math.abs(qtyChanged);
          if (typeRaw.includes('adjust') || typeRaw.includes('damage') || typeRaw.includes('return')) {
            txnType = 'ADJUSTMENT'; signedQty = qtyChanged;
          } else if (typeRaw.includes('issue') || typeRaw.includes('out') || qtyChanged < 0) {
            txnType = 'MATERIAL_ISSUE'; signedQty = -Math.abs(qtyChanged);
          }

          const existingProd = prodBySku.get(sku.toLowerCase());
          const remarks = pickField(rowMap, ['remarks']);

          await insertTxn({
            id: `TXN-${tag}`, txn_code: txnCode,
            product_id: existingProd?.id || `PRD-${sku}`, sku_code: sku, product_name: prodName || sku,
            uom: pickField(rowMap, ['uom', 'unit']) || 'Pcs',
            warehouse_id: existingProd?.warehouse_id || 'WH-01',
            warehouse_name: pickField(rowMap, ['warehouse', 'warehouse name']) || existingProd?.warehouse_name || 'Main Plant Store',
            bin_code: pickField(rowMap, ['rack bin', 'bin']) || existingProd?.bin_code || 'Z1-R01-B01',
            txn_type: txnType, quantity_changed: signedQty,
            running_balance: parseExcelInt(pickField(rowMap, ['closing balance', 'balance']), existingProd?.current_stock ?? 0),
            unit_cost: parseExcelDouble(pickField(rowMap, ['unit cost (inr)', 'unit cost', 'cost']), 0),
            reference_doc_no: pickField(rowMap, ['ref doc no', 'reference']) || 'IMP-XLSX',
            supplier_or_department: pickField(rowMap, ['supplier / issue name', 'supplier', 'department']) || 'Excel Import',
            requested_by: pickField(rowMap, ['handled by', 'requested by']) || 'Excel Importer',
            remarks: remarks ? (remarks.toLowerCase().includes('imported from ') ? remarks : `${remarks} | Imported from ${fileName}`) : `Imported from ${fileName}`,
            created_at: parseExcelDateSql(pickField(rowMap, ['date & time', 'date', 'timestamp']), true),
          });
          continue;
        }

        const sku = pickField(rowMap, ['sku code', 'sku', 'item code', 'material code', 'code']);
        const productName = pickField(rowMap, ['product name', 'item name', 'material name', 'description', 'product']);
        if ((!sku && !productName) || looksLikeFormulaOrSummary(sku) || looksLikeFormulaOrSummary(productName)) {
          skippedRows.push(`${sheetName} (Row ${r + 1})`); continue;
        }

        const finalSku = sku || `SKU-${1000 + prodBySku.size + 1}`;
        const finalName = productName || finalSku;
        const finalCat = pickField(rowMap, ['category', 'group']) || 'Raw Material';
        const finalSub = pickField(rowMap, ['sub-category', 'subcategory', 'sub category']) || 'General';
        const finalWh = pickField(rowMap, ['warehouse', 'warehouse name', 'godown', 'store']) || 'Raw Material Godown';
        const finalBin = pickField(rowMap, ['rack bin', 'bin code', 'bin', 'location']) || 'Z1-R01-B01';

        await ensureCategoryAndSub(finalCat, finalSub, tag);
        const { wh, bin } = await ensureWarehouseAndBin(finalWh, finalBin, tag);

        const buyPrice = parseExcelDouble(pickField(rowMap, ['purchase price (inr)', 'purchase price', 'purchase cost', 'cost', 'unit cost']), 100);
        await upsertProduct({
          id: `PRD-${tag}`, sku_code: finalSku, product_name: finalName,
          category: finalCat, sub_category: finalSub, uom: pickField(rowMap, ['uom', 'unit']) || 'Pcs',
          warehouse_id: wh.id, warehouse_name: wh.name, bin_id: bin.id, bin_code: finalBin,
          purchase_price: buyPrice,
          selling_price: parseExcelDouble(pickField(rowMap, ['selling price (inr)', 'selling price', 'sell price', 'price']), buyPrice * 1.25),
          min_reorder_level: parseExcelInt(pickField(rowMap, ['min reorder level', 'reorder level', 'min level']), 10),
          current_stock: parseExcelInt(pickField(rowMap, ['closing stock', 'current stock', 'opening stock', 'stock', 'qty', 'quantity']), 0),
          expiry_date: parseExcelDateSql(pickField(rowMap, ['expiry date', 'expiry', 'exp date']), false),
        });
      }
    }

    const totalImported = categoriesAdded + subCategoriesAdded + warehousesAdded + binsAdded + productsAdded + productsUpdated + transactionsAdded;
    if (!matchedAnyValidSheet || totalImported === 0) {
      throw createHttpError(400, `Wrong file format! "${fileName}" does not match the required Inventory Excel format.`);
    }

    await conn.commit();
    return {
      summary: {
        fileName, categoriesAdded, subCategoriesAdded, warehousesAdded, binsAdded,
        productsAdded, productsUpdated, transactionsAdded, skippedRows,
        wasOverwritten: Boolean(alreadyImported && overwrite),
      },
    };
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}

function parseExcel(fileBase64) {
  if (!fileBase64) throw createHttpError(400, 'Missing fileBase64 payload.');
  const workbook = XLSX.read(Buffer.from(fileBase64, 'base64'), { type: 'buffer' });
  const sheets = {};
  for (const sheetName of workbook.SheetNames) {
    const rows = XLSX.utils.sheet_to_json(workbook.Sheets[sheetName], { header: 1, raw: false, defval: '' });
    sheets[sheetName] = rows.slice(0, 2000).map((row) =>
      row.slice(0, 260).map((cell) => (cell == null ? '' : String(cell).trim()))
    );
  }
  return sheets;
}

async function bulkSync(companyId, body) {
  for (const p of body.projects || []) await saveProject(companyId, p);
  for (const l of body.projectLogs || []) await saveProjectLog(companyId, l);
}

module.exports = {
  getCatalogue,
  getLedger,
  addWarehouse,
  updateWarehouse,
  deleteWarehouse,
  addBinsToWarehouse,
  renameBin,
  deleteBin,
  addCategory,
  updateCategory,
  deleteCategory,
  addSubCategory,
  renameSubCategory,
  deleteSubCategory,
  saveProduct,
  receiveStockGrn,
  issueMaterialOutward,
  recordAdjustment,
  recordProjectReturn,
  saveProductRequest,
  updateProductRequestStatus,
  saveStockRequest,
  approveStockRequest,
  rejectStockRequest,
  forwardMaterialRequestToPurchase,
  saveProject,
  updateProjectStatus,
  saveProjectLog,
  importProjectsExcel,
  importInventoryExcel,
  parseExcel,
  bulkSync,
};