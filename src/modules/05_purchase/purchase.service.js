const db = require('../../config/db');
const { toSqlDate } = require('../../utils/inv_pur.utils');
const { createHttpError } = require('../../middlewares/error.middleware');

async function getState(companyId) {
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

  return { vendors, purchaseOrders, purchaseQueue, rejections };
}

async function saveVendor(companyId, v) {
  if (!v.name || !String(v.name).trim()) {
    throw createHttpError(400, 'Vendor name is required.');
  }

  const vendorId = v.id || `VND-${Date.now()}`;
  let vendorCode = (v.vendor_code || '').trim();
  if (!vendorCode) {
    const [[{ cnt }]] = await db.query(
      'SELECT COUNT(*) AS cnt FROM pur_vendors WHERE company_id = ?',
      [companyId]
    );
    vendorCode = `VND-${101 + Number(cnt)}`;
  }

  await db.query(
    `INSERT INTO pur_vendors (
      id, company_id, vendor_code, name, contact_person, phone, email, gstin, address, pincode, payment_terms, status
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON DUPLICATE KEY UPDATE
      name=VALUES(name), contact_person=VALUES(contact_person), phone=VALUES(phone),
      email=VALUES(email), gstin=VALUES(gstin), address=VALUES(address),
      pincode=VALUES(pincode), payment_terms=VALUES(payment_terms), status=VALUES(status)`,
    [
      vendorId,
      companyId,
      vendorCode,
      String(v.name).trim(),
      (v.contact_person || '').trim(),
      (v.phone || '').trim(),
      (v.email || '').trim(),
      (v.gstin || '').trim(),
      (v.address || '').trim(),
      (v.pincode || '').trim(),
      (v.payment_terms || 'Net 30').trim(),
      v.status || 'Active',
    ]
  );

  return { id: vendorId, vendor_code: vendorCode };
}

async function deleteVendor(companyId, vendorId) {
  await db.query(
    'DELETE FROM pur_vendors WHERE company_id = ? AND id = ?',
    [companyId, vendorId]
  );
}

async function addToQueue(companyId, r) {
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();

    await conn.query(
      `INSERT INTO pur_queue (
        id, company_id, request_no, product_id, sku_code, product_name, category,
        warehouse_id, warehouse_name, bin_code, requested_qty, uom,
        estimated_unit_price, priority, status, requested_by, required_by_date, remarks, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON DUPLICATE KEY UPDATE status=VALUES(status)`,
      [
        r.id || `LOW-${r.product_id}-${Date.now()}`,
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
        r.status || 'poCreated',
        r.requested_by || 'Staff',
        toSqlDate(r.required_by_date) || toSqlDate(new Date()),
        r.remarks || '',
        toSqlDate(r.created_at) || toSqlDate(new Date()),
      ]
    );

    if (r.id && !String(r.id).startsWith('LOW-')) {
      await conn.query(
        'UPDATE inv_product_requests SET status = ? WHERE id = ? AND company_id = ?',
        ['poCreated', r.id, companyId]
      );
    }

    await conn.commit();
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}

async function removeFromQueue(companyId, queueId) {
  await db.query(
    'DELETE FROM pur_queue WHERE company_id = ? AND id = ?',
    [companyId, queueId]
  );
}

async function saveOrder(companyId, o) {
  if (Number(o.quantity || 0) <= 0) {
    throw createHttpError(400, 'Quantity must be greater than 0.');
  }

  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();

    const poId = o.id || `PO-${Date.now()}`;
    let poNumber = (o.po_number || '').trim();
    if (!poNumber) {
      const year = new Date().getFullYear();
      const [[{ cnt }]] = await conn.query(
        'SELECT COUNT(*) AS cnt FROM pur_orders WHERE company_id = ?',
        [companyId]
      );
      poNumber = `PO-${year}-${1001 + Number(cnt)}`;
    }

    await conn.query(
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
        poId,
        companyId,
        poNumber,
        o.linked_request_id || null,
        o.linked_request_no || null,
        o.product_id,
        o.sku_code,
        o.product_name,
        o.category || 'Raw Material',
        o.warehouse_name || '',
        o.bin_code || '',
        Number(o.quantity),
        o.uom || 'Pcs',
        o.purchase_mode || 'popOffline',
        Number(o.pop_price || 0),
        Number(o.online_price || 0),
        Number(o.final_unit_cost || 0),
        (o.company_or_store_name || '').trim(),
        (o.product_link || '').trim(),
        (o.recipient_name || '').trim(),
        toSqlDate(o.expected_arrival_date) || toSqlDate(new Date()),
        toSqlDate(o.created_at) || toSqlDate(new Date()),
        (o.remarks || '').trim(),
        o.approval_status || 'approved',
        toSqlDate(o.approval_date) || toSqlDate(new Date()),
        (o.rejection_reason || '').trim(),
        o.is_received_in_inventory ? 1 : 0,
        toSqlDate(o.received_date),
        o.is_rejected_by_inventory ? 1 : 0,
        (o.inventory_rejected_by || '').trim(),
        (o.inventory_rejection_reason || '').trim(),
        toSqlDate(o.inventory_rejection_date),
      ]
    );

    if (o.linked_request_id) {
      await conn.query(
        'DELETE FROM pur_queue WHERE company_id = ? AND id = ?',
        [companyId, o.linked_request_id]
      );
      await conn.query(
        'UPDATE inv_product_requests SET status = ? WHERE company_id = ? AND id = ?',
        ['poCreated', companyId, o.linked_request_id]
      );
    }

    await conn.commit();
    return {
      id: poId,
      po_number: poNumber,
      message: `${poNumber} approved & ordered! Sent to Inventory for Delivery Done.`,
    };
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}

async function approveOrder(companyId, poId, expectedArrivalDate) {
  await db.query(
    `UPDATE pur_orders
     SET approval_status = 'approved',
         approval_date = NOW(),
         expected_arrival_date = COALESCE(?, expected_arrival_date),
         rejection_reason = ''
     WHERE id = ? AND company_id = ?`,
    [toSqlDate(expectedArrivalDate), poId, companyId]
  );
}

async function rejectOrderByInventory(companyId, poId, { rejected_by, reason }) {
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();

    const [orders] = await conn.query(
      'SELECT linked_request_id FROM pur_orders WHERE id = ? AND company_id = ?',
      [poId, companyId]
    );
    if (orders.length === 0) {
      throw createHttpError(404, 'Purchase Order not found.');
    }

    await conn.query(
      `UPDATE pur_orders
       SET is_rejected_by_inventory = 1,
           inventory_rejected_by = ?,
           inventory_rejection_reason = ?,
           inventory_rejection_date = NOW()
       WHERE id = ? AND company_id = ?`,
      [(rejected_by || 'Store Staff').trim(), (reason || '').trim(), poId, companyId]
    );

    if (orders[0].linked_request_id) {
      await conn.query(
        'UPDATE inv_product_requests SET status = ? WHERE id = ? AND company_id = ?',
        ['rejected', orders[0].linked_request_id, companyId]
      );
    }

    await conn.commit();
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}

async function receiveOrderIntoInventory(companyId, poId, payload = {}) {
  const body = typeof payload === 'string' ? { received_by: payload } : (payload || {});
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();

    const [orders] = await conn.query(
      'SELECT * FROM pur_orders WHERE id = ? AND company_id = ? FOR UPDATE',
      [poId, companyId]
    );
    if (orders.length === 0) {
      throw createHttpError(404, 'Purchase Order not found.');
    }

    const po = orders[0];
    if (po.approval_status !== 'approved') {
      throw createHttpError(400, 'Only Accounts-approved orders can be received into stock.');
    }
    if (po.is_received_in_inventory) {
      throw createHttpError(400, 'Already received into Inventory.');
    }

    const orderedQty = Number(po.quantity || 0);
    const hasSplit = body.good_qty !== undefined || body.damaged_qty !== undefined;
    const goodQty = hasSplit ? Number(body.good_qty ?? 0) : orderedQty;
    const damagedQty = hasSplit ? Number(body.damaged_qty ?? (orderedQty - goodQty)) : 0;
    const damageRemarks = (body.damage_remarks || '').trim();

    if (!Number.isFinite(goodQty) || !Number.isFinite(damagedQty) || goodQty < 0 || damagedQty < 0) {
      throw createHttpError(400, 'Good and Damaged quantities must be valid non-negative numbers.');
    }
    if (goodQty + damagedQty !== orderedQty) {
      throw createHttpError(
        400,
        `Good (${goodQty}) + Damaged (${damagedQty}) must equal Ordered Qty (${orderedQty}).`
      );
    }

    const [products] = await conn.query(
      'SELECT * FROM inv_products WHERE company_id = ? AND (id = ? OR LOWER(sku_code) = LOWER(?)) LIMIT 1 FOR UPDATE',
      [companyId, po.product_id, po.sku_code]
    );

    const receiver = (body.received_by || po.recipient_name || 'Store Staff').trim();
    const modeLabel = po.purchase_mode === 'online' ? 'Online' : 'POP';
    const incomingCost = Number(po.final_unit_cost || 0);

    if (products.length > 0) {
      const prod = products[0];
      const oldStock = Number(prod.current_stock || 0);
      const oldPrice = Number(prod.purchase_price || 0);
      const newStock = oldStock + goodQty;

      // Only add GOOD quantity into stock & compute WAC on goodQty
      if (goodQty > 0) {
        const weightedAvgPrice =
          oldStock > 0 && newStock > 0
            ? Number((((oldStock * oldPrice) + (goodQty * incomingCost)) / newStock).toFixed(4))
            : incomingCost;

        await conn.query(
          `UPDATE inv_products
           SET current_stock = ?, purchase_price = ?,
               warehouse_name = COALESCE(NULLIF(?, ''), warehouse_name),
               bin_code = COALESCE(NULLIF(?, ''), bin_code)
           WHERE id = ? AND company_id = ?`,
          [newStock, weightedAvgPrice, po.warehouse_name, po.bin_code, prod.id, companyId]
        );

        const grnRemarks = damagedQty > 0
          ? `Auto-GRN (${modeLabel} | ${po.po_number}) | Good: ${goodQty} ${prod.uom}, Transit Damaged: ${damagedQty} ${prod.uom} | Avg Cost: ₹${weightedAvgPrice.toFixed(2)}`
          : `Auto-GRN from Purchase Module (${modeLabel} | ${po.po_number} | Avg Cost: ₹${weightedAvgPrice.toFixed(2)})`;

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
            prod.warehouse_id || '',
            po.warehouse_name || prod.warehouse_name || '',
            po.bin_code || prod.bin_code || '',
            goodQty,
            newStock,
            incomingCost,
            po.po_number,
            po.company_or_store_name,
            receiver,
            grnRemarks,
          ]
        );
      }

      // Log damaged pieces separately in ledger (0 stock impact, full audit trail for vendor claim)
      if (damagedQty > 0) {
        const dmgDetails = [
          `Transit Damage / Rejected on GRN (${po.po_number})`,
          `Damaged Qty: ${damagedQty} ${prod.uom} @ ₹${incomingCost} (Excluded from stock)`,
          `Vendor: ${po.company_or_store_name || 'N/A'}`,
          damageRemarks,
        ].filter(Boolean).join(' | ');

        await conn.query(
          `INSERT INTO inv_transactions (
            id, company_id, txn_code, product_id, sku_code, product_name, uom,
            warehouse_id, warehouse_name, bin_code, txn_type, quantity_changed,
            running_balance, unit_cost, reference_doc_no, supplier_or_department, requested_by, remarks
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ADJUSTMENT', 0, ?, ?, ?, 'Transit Damage / GRN Rejected', ?, ?)`,
          [
            `TXN-DMG-${Date.now() + 1}`,
            companyId,
            `DMG-${Math.floor(9000 + Math.random() * 999)}`,
            prod.id,
            prod.sku_code,
            prod.product_name,
            prod.uom,
            prod.warehouse_id || '',
            po.warehouse_name || prod.warehouse_name || '',
            po.bin_code || prod.bin_code || '',
            newStock,
            incomingCost,
            po.po_number,
            receiver,
            dmgDetails,
          ]
        );
      }
    }

    const qcNote = damagedQty > 0
      ? `QC Split: Good ${goodQty} ${po.uom}, Damaged ${damagedQty} ${po.uom}${damageRemarks ? ` (${damageRemarks})` : ''}`
      : '';
    const updatedPoRemarks = qcNote
      ? (po.remarks ? `${po.remarks} | ${qcNote}` : qcNote)
      : (po.remarks || '');

    await conn.query(
      `UPDATE pur_orders
       SET is_received_in_inventory = 1, received_date = NOW(), remarks = ?
       WHERE id = ? AND company_id = ?`,
      [updatedPoRemarks, poId, companyId]
    );

    if (po.linked_request_id) {
      await conn.query(
        'UPDATE inv_product_requests SET status = ? WHERE id = ? AND company_id = ?',
        ['received', po.linked_request_id, companyId]
      );
    }

    await conn.commit();
    return {
      goodQty,
      damagedQty,
      message: damagedQty > 0
        ? `${po.po_number} QC done! +${goodQty} ${po.uom} good stock added, ${damagedQty} ${po.uom} logged as transit damaged.`
        : `${po.po_number} received! +${goodQty} ${po.uom} auto-added to Inventory stock.`,
    };
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}

async function saveRejection(companyId, { request_id, rejected_by, reason }) {
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();

    await conn.query(
      `INSERT INTO pur_request_rejections (request_id, company_id, rejected_by, reason)
       VALUES (?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE rejected_by=VALUES(rejected_by), reason=VALUES(reason)`,
      [request_id, companyId, (rejected_by || 'Staff').trim(), (reason || '').trim()]
    );

    await conn.query(
      'UPDATE inv_product_requests SET status = ? WHERE id = ? AND company_id = ?',
      ['rejected', request_id, companyId]
    );

    await conn.commit();
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}

module.exports = {
  getState,
  saveVendor,
  deleteVendor,
  addToQueue,
  removeFromQueue,
  saveOrder,
  approveOrder,
  rejectOrderByInventory,
  receiveOrderIntoInventory,
  saveRejection,
};
