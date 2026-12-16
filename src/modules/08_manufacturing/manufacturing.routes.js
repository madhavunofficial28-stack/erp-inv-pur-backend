const express = require('express');
const fs = require('fs');
const path = require('path');

const EMP_ID_REGEX = /^0\d+$/;
const isValidEmpId = (v) => typeof v === 'string' && EMP_ID_REGEX.test(v.trim());
const toNum = (v, fb = 0) => (Number.isFinite(Number(v)) ? Number(v) : fb);
const r2 = (v) => Math.round((toNum(v) + Number.EPSILON) * 100) / 100;
const todayISO = () => new Date().toISOString().slice(0, 10);
const getCompanyId = (req) => parseInt(req.headers['x-company-id'] || '1', 10) || 1;

function safeJsonParse(val, fallback) {
  if (val == null) return fallback;
  if (typeof val === 'object') return val;
  try {
    return JSON.parse(val);
  } catch {
    return fallback;
  }
}

// Resolves mysql2 promise pool regardless of how ./config/db exports it
function resolvePool(dbExport) {
  const raw = dbExport?.pool || dbExport?.db || dbExport;
  return typeof raw.promise === 'function' ? raw.promise() : raw;
}

// Auto-initialize all 9 mfg_* tables from manufacturing_schema.sql
async function initManufacturingTables(dbExport) {
  const pool = resolvePool(dbExport);
  const schemaPath = path.join(__dirname, 'manufacturing_schema.sql');
  const sqlText = fs.readFileSync(schemaPath, 'utf8');
  const statements = sqlText
    .split(';')
    .map((s) => s.replace(/--.*$/gm, '').trim())
    .filter(Boolean);

  for (const stmt of statements) {
    await pool.query(stmt);
  }
  console.log('✅ Manufacturing module tables verified/initialized.');
}

// Sequential Auto-Locked Code Generator (e.g., BOM-001, WO-001, QC-001, BATCH-001)
async function generateNextCode(conn, table, column, prefix, companyId) {
  const [rows] = await conn.query(
    `SELECT ${column} AS code FROM ${table} WHERE company_id = ? AND ${column} LIKE ?`,
    [companyId, `${prefix}-%`]
  );
  let maxSeq = 0;
  const re = new RegExp(`^${prefix}-(\\d+)$`, 'i');
  for (const row of rows) {
    const m = re.exec(String(row.code || '').trim());
    if (m) {
      const n = parseInt(m[1], 10);
      if (n > maxSeq) maxSeq = n;
    }
  }
  return `${prefix}-${String(maxSeq + 1).padStart(3, '0')}`;
}

// Dynamic table column discovery for safe cross-module writes
const tableColumnsCache = new Map();
async function getTableColumns(conn, tableName) {
  if (tableColumnsCache.has(tableName)) return tableColumnsCache.get(tableName);
  try {
    const [rows] = await conn.query(`SHOW COLUMNS FROM \`${tableName}\``);
    const cols = new Set(rows.map((r) => r.Field));
    tableColumnsCache.set(tableName, cols);
    return cols;
  } catch {
    return new Set();
  }
}

async function dynamicInsert(conn, tableName, data) {
  const cols = await getTableColumns(conn, tableName);
  if (cols.size === 0) return false;
  const keys = Object.keys(data).filter((k) => cols.has(k) && data[k] !== undefined);
  if (keys.length === 0) return false;
  const placeholders = keys.map(() => '?').join(', ');
  const values = keys.map((k) => data[k]);
  await conn.query(
    `INSERT INTO \`${tableName}\` (${keys.map((k) => `\`${k}\``).join(', ')}) VALUES (${placeholders})`,
    values
  );
  return true;
}

// Fetch live inventory stock map indexed by uppercase SKU
async function fetchInventoryStockMap(conn, companyId) {
  const cols = await getTableColumns(conn, 'inv_products');
  if (cols.size === 0) return new Map();
  const hasCompany = cols.has('company_id');
  const [rows] = await conn.query(
    `SELECT * FROM inv_products ${hasCompany ? 'WHERE company_id = ?' : ''}`,
    hasCompany ? [companyId] : []
  );
  const map = new Map();
  for (const r of rows) {
    const sku = String(r.sku_code || r.sku || '').trim().toUpperCase();
    if (sku) map.set(sku, r);
  }
  return map;
}

// Recursive Multi-Level BOM Explosion with circular-reference guard
async function explodeBomMaterials(conn, bomId, multiplier = 1, visited = new Set()) {
  if (visited.has(bomId)) return [];
  visited.add(bomId);

  const [items] = await conn.query('SELECT * FROM mfg_bom_items WHERE bom_id = ?', [bomId]);
  const aggregated = new Map();

  for (const item of items) {
    const scrapFactor = 1 + toNum(item.scrap_pct) / 100;
    const effectiveQty = toNum(item.qty_per_unit) * multiplier * scrapFactor;

    if (item.item_type === 'SUB_ASSEMBLY' && item.sub_bom_id) {
      const subItems = await explodeBomMaterials(
        conn,
        item.sub_bom_id,
        effectiveQty,
        new Set(visited)
      );
      for (const s of subItems) {
        const key = s.material_sku.toUpperCase();
        if (aggregated.has(key)) {
          const ex = aggregated.get(key);
          ex.required_qty = r2(ex.required_qty + s.required_qty);
        } else {
          aggregated.set(key, { ...s });
        }
      }
    } else {
      const key = String(item.material_sku).trim().toUpperCase();
      if (aggregated.has(key)) {
        const ex = aggregated.get(key);
        ex.required_qty = r2(ex.required_qty + effectiveQty);
      } else {
        aggregated.set(key, {
          material_product_id: item.material_product_id || null,
          material_sku: item.material_sku,
          material_name: item.material_name,
          unit: item.unit || 'Pcs',
          scrap_pct: toNum(item.scrap_pct),
          unit_cost: toNum(item.unit_cost),
          required_qty: r2(effectiveQty),
        });
      }
    }
  }
  return Array.from(aggregated.values());
}

// Compute live Work Order Costing (Material + Labour + Overhead vs Standard)
async function computeWorkOrderCosting(conn, wo) {
  const [matRows] = await conn.query(
    `SELECT
       COALESCE(SUM(CASE WHEN log_type = 'ISSUE' THEN total_cost ELSE 0 END), 0) AS issued_cost,
       COALESCE(SUM(CASE WHEN log_type = 'RETURN' THEN total_cost ELSE 0 END), 0) AS returned_cost
     FROM mfg_material_logs WHERE work_order_id = ?`,
    [wo.id]
  );
  const materialCost = r2(toNum(matRows[0]?.issued_cost) - toNum(matRows[0]?.returned_cost));

  const [opRows] = await conn.query(
    `SELECT COALESCE(SUM(actual_hours * labour_rate_per_hr), 0) AS labour_cost,
            COALESCE(SUM(actual_hours), 0) AS total_hours
     FROM mfg_wo_operations WHERE work_order_id = ?`,
    [wo.id]
  );
  const labourCost = r2(opRows[0]?.labour_cost);
  const totalHours = r2(opRows[0]?.total_hours);
  const overheadCost = r2(wo.overhead_cost);
  const totalActualCost = r2(materialCost + labourCost + overheadCost);

  const [bomRows] = await conn.query('SELECT * FROM mfg_boms WHERE id = ?', [wo.bom_id]);
  const bom = bomRows[0];
  const stdUnitCost = bom
    ? r2(toNum(bom.standard_material_cost) + toNum(bom.standard_labour_cost) + toNum(bom.standard_overhead_cost))
    : 0;
  const qtyBasis = Math.max(toNum(wo.qc_passed_qty) || toNum(wo.produced_qty) || toNum(wo.target_qty), 1);
  const standardTotalCost = r2(stdUnitCost * toNum(wo.target_qty));
  const costPerUnit = r2(totalActualCost / qtyBasis);
  const variance = r2(totalActualCost - standardTotalCost);

  return {
    work_order_id: wo.id,
    wo_code: wo.wo_code,
    finished_sku: wo.finished_sku,
    finished_product_name: wo.finished_product_name,
    target_qty: toNum(wo.target_qty),
    produced_qty: toNum(wo.produced_qty),
    qc_passed_qty: toNum(wo.qc_passed_qty),
    material_cost: materialCost,
    labour_cost: labourCost,
    total_labour_hours: totalHours,
    overhead_cost: overheadCost,
    total_cost: totalActualCost,
    cost_per_unit: costPerUnit,
    standard_unit_cost: stdUnitCost,
    standard_total_cost: standardTotalCost,
    cost_variance: variance,
  };
}

function createManufacturingRouter(dbExport) {
  const pool = resolvePool(dbExport);
  const router = express.Router();

  // ==========================================================================
  // 1. BOOTSTRAP (Single fast load for Flutter ManufacturingService)
  // ==========================================================================
  router.get('/bootstrap', async (req, res) => {
    const companyId = getCompanyId(req);
    try {
      const [boms] = await pool.query(
        'SELECT * FROM mfg_boms WHERE company_id = ? ORDER BY id DESC',
        [companyId]
      );
      const bomIds = boms.map((b) => b.id);
      let bomItems = [];
      if (bomIds.length > 0) {
        const [rows] = await pool.query(
          `SELECT * FROM mfg_bom_items WHERE bom_id IN (${bomIds.map(() => '?').join(',')}) ORDER BY id ASC`,
          bomIds
        );
        bomItems = rows;
      }
      const itemsByBom = new Map();
      for (const it of bomItems) {
        if (!itemsByBom.has(it.bom_id)) itemsByBom.set(it.bom_id, []);
        itemsByBom.get(it.bom_id).push(it);
      }
      const enrichedBoms = boms.map((b) => ({ ...b, items: itemsByBom.get(b.id) || [] }));

      const [workOrders] = await pool.query(
        'SELECT * FROM mfg_work_orders WHERE company_id = ? ORDER BY id DESC',
        [companyId]
      );
      const woIds = workOrders.map((w) => w.id);
      let operations = [];
      if (woIds.length > 0) {
        const [rows] = await pool.query(
          `SELECT * FROM mfg_wo_operations WHERE work_order_id IN (${woIds.map(() => '?').join(',')}) ORDER BY step_order ASC, id ASC`,
          woIds
        );
        operations = rows;
      }
      const opsByWo = new Map();
      for (const op of operations) {
        if (!opsByWo.has(op.work_order_id)) opsByWo.set(op.work_order_id, []);
        opsByWo.get(op.work_order_id).push(op);
      }
      const enrichedWos = workOrders.map((w) => ({
        ...w,
        worker_emp_ids: safeJsonParse(w.worker_emp_ids, []),
        operations: opsByWo.get(w.id) || [],
      }));

      const [materialLogs] = await pool.query(
        'SELECT * FROM mfg_material_logs WHERE company_id = ? ORDER BY id DESC LIMIT 300',
        [companyId]
      );
      const [dailyEntries] = await pool.query(
        'SELECT * FROM mfg_daily_production WHERE company_id = ? ORDER BY entry_date DESC, id DESC LIMIT 300',
        [companyId]
      );
      const [qcChecklists] = await pool.query(
        'SELECT * FROM mfg_qc_checklists WHERE company_id = ? ORDER BY finished_sku ASC, id ASC',
        [companyId]
      );
      const [qcInspectionsRaw] = await pool.query(
        'SELECT * FROM mfg_qc_inspections WHERE company_id = ? ORDER BY id DESC LIMIT 300',
        [companyId]
      );
      const qcInspections = qcInspectionsRaw.map((q) => ({
        ...q,
        checklist_results: safeJsonParse(q.checklist_results, []),
      }));
      const [finishedGoods] = await pool.query(
        'SELECT * FROM mfg_finished_goods WHERE company_id = ? ORDER BY id DESC LIMIT 300',
        [companyId]
      );

      // Compute Shortage Alert count across Planned & In Progress work orders
      const invMap = await fetchInventoryStockMap(pool, companyId);
      let shortageAlertCount = 0;
      for (const wo of enrichedWos) {
        if (wo.status === 'Planned' || wo.status === 'In Progress') {
          const reqs = await explodeBomMaterials(pool, wo.bom_id, toNum(wo.target_qty));
          for (const item of reqs) {
            const inv = invMap.get(item.material_sku.toUpperCase());
            const avail = toNum(inv?.current_stock);
            if (avail < item.required_qty) shortageAlertCount++;
          }
        }
      }

      const today = todayISO();
      const todayCompletedUnits = finishedGoods
        .filter((f) => String(f.received_date).slice(0, 10) === today)
        .reduce((s, f) => s + toNum(f.received_qty), 0);

      const nextCodes = {
        bom: await generateNextCode(pool, 'mfg_boms', 'bom_code', 'BOM', companyId),
        wo: await generateNextCode(pool, 'mfg_work_orders', 'wo_code', 'WO', companyId),
        qc: await generateNextCode(pool, 'mfg_qc_inspections', 'qc_code', 'QC', companyId),
        batch: await generateNextCode(pool, 'mfg_finished_goods', 'batch_code', 'BATCH', companyId),
      };

      res.json({
        success: true,
        nextCodes,
        kpis: {
          activeWorkOrders: enrichedWos.filter((w) => ['Planned', 'In Progress'].includes(w.status)).length,
          inProgressUnits: r2(
            enrichedWos
              .filter((w) => w.status === 'In Progress')
              .reduce((s, w) => s + Math.max(toNum(w.target_qty) - toNum(w.finished_received_qty), 0), 0)
          ),
          materialShortageAlerts: shortageAlertCount,
          todayCompletedUnits: r2(todayCompletedUnits),
        },
        boms: enrichedBoms,
        workOrders: enrichedWos,
        materialLogs,
        dailyProduction: dailyEntries,
        qcChecklists,
        qcInspections,
        finishedGoods,
      });
    } catch (err) {
      console.error('[MFG_BOOTSTRAP]', err);
      res.status(500).json({ success: false, message: err.message });
    }
  });

  // ==========================================================================
  // 2. BOM MASTER (CRUD, Revisions, Multi-Level Sub-Assemblies)
  // ==========================================================================
  router.get('/boms/next-code', async (req, res) => {
    try {
      const code = await generateNextCode(pool, 'mfg_boms', 'bom_code', 'BOM', getCompanyId(req));
      res.json({ success: true, code });
    } catch (err) {
      res.status(500).json({ success: false, message: err.message });
    }
  });

  router.post('/boms', async (req, res) => {
    const companyId = getCompanyId(req);
    const {
      finished_product_id,
      finished_sku,
      finished_product_name,
      unit = 'Pcs',
      version = 'v1.0',
      parent_bom_id = null,
      standard_labour_cost = 0,
      standard_overhead_cost = 0,
      notes = '',
      created_by_emp_id,
      items = [],
    } = req.body;

    if (!isValidEmpId(created_by_emp_id)) {
      return res.status(400).json({ success: false, message: 'Employee ID must be numeric and start with 0 (e.g., 028).' });
    }
    if (!finished_sku || !finished_product_name || !Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ success: false, message: 'Finished product and at least 1 raw material/sub-assembly are required.' });
    }

    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();
      const bomCode = req.body.bom_code_override || (await generateNextCode(conn, 'mfg_boms', 'bom_code', 'BOM', companyId));

      let stdMatCost = 0;
      const preparedItems = items.map((it) => {
        const qty = toNum(it.qty_per_unit);
        const scrap = toNum(it.scrap_pct);
        const uCost = toNum(it.unit_cost);
        const lineCost = r2(qty * (1 + scrap / 100) * uCost);
        stdMatCost = r2(stdMatCost + lineCost);
        return {
          item_type: it.item_type === 'SUB_ASSEMBLY' ? 'SUB_ASSEMBLY' : 'RAW_MATERIAL',
          material_product_id: it.material_product_id || null,
          material_sku: String(it.material_sku || '').trim(),
          material_name: String(it.material_name || '').trim(),
          sub_bom_id: it.sub_bom_id ? parseInt(it.sub_bom_id, 10) : null,
          qty_per_unit: qty,
          unit: it.unit || 'Pcs',
          scrap_pct: scrap,
          unit_cost: uCost,
          line_cost: lineCost,
        };
      });

      const [ins] = await conn.query(
        `INSERT INTO mfg_boms
          (company_id, bom_code, version, parent_bom_id, finished_product_id, finished_sku, finished_product_name,
           unit, standard_material_cost, standard_labour_cost, standard_overhead_cost, is_active, notes, created_by_emp_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
        [
          companyId, bomCode, version, parent_bom_id, finished_product_id || null,
          finished_sku.trim(), finished_product_name.trim(), unit,
          stdMatCost, r2(standard_labour_cost), r2(standard_overhead_cost), notes, created_by_emp_id.trim(),
        ]
      );
      const bomId = ins.insertId;

      for (const it of preparedItems) {
        await conn.query(
          `INSERT INTO mfg_bom_items
            (bom_id, item_type, material_product_id, material_sku, material_name, sub_bom_id, qty_per_unit, unit, scrap_pct, unit_cost, line_cost)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            bomId, it.item_type, it.material_product_id, it.material_sku, it.material_name,
            it.sub_bom_id, it.qty_per_unit, it.unit, it.scrap_pct, it.unit_cost, it.line_cost,
          ]
        );
      }

      await conn.commit();
      res.status(201).json({ success: true, id: bomId, bom_code: bomCode, message: `BOM ${bomCode} (${version}) created.` });
    } catch (err) {
      await conn.rollback();
      res.status(500).json({ success: false, message: err.message });
    } finally {
      conn.release();
    }
  });

  router.put('/boms/:id', async (req, res) => {
    const bomId = parseInt(req.params.id, 10);
    const { standard_labour_cost = 0, standard_overhead_cost = 0, notes = '', is_active = 1, items = [] } = req.body;
    if (!Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ success: false, message: 'At least 1 BOM item is required.' });
    }

    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();
      let stdMatCost = 0;
      await conn.query('DELETE FROM mfg_bom_items WHERE bom_id = ?', [bomId]);

      for (const it of items) {
        const qty = toNum(it.qty_per_unit);
        const scrap = toNum(it.scrap_pct);
        const uCost = toNum(it.unit_cost);
        const lineCost = r2(qty * (1 + scrap / 100) * uCost);
        stdMatCost = r2(stdMatCost + lineCost);
        await conn.query(
          `INSERT INTO mfg_bom_items
            (bom_id, item_type, material_product_id, material_sku, material_name, sub_bom_id, qty_per_unit, unit, scrap_pct, unit_cost, line_cost)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            bomId,
            it.item_type === 'SUB_ASSEMBLY' ? 'SUB_ASSEMBLY' : 'RAW_MATERIAL',
            it.material_product_id || null,
            String(it.material_sku || '').trim(),
            String(it.material_name || '').trim(),
            it.sub_bom_id ? parseInt(it.sub_bom_id, 10) : null,
            qty,
            it.unit || 'Pcs',
            scrap,
            uCost,
            lineCost,
          ]
        );
      }

      await conn.query(
        `UPDATE mfg_boms
         SET standard_material_cost = ?, standard_labour_cost = ?, standard_overhead_cost = ?, notes = ?, is_active = ?
         WHERE id = ?`,
        [stdMatCost, r2(standard_labour_cost), r2(standard_overhead_cost), notes, is_active ? 1 : 0, bomId]
      );
      await conn.commit();
      res.json({ success: true, message: 'BOM updated successfully.' });
    } catch (err) {
      await conn.rollback();
      res.status(500).json({ success: false, message: err.message });
    } finally {
      conn.release();
    }
  });

  router.post('/boms/:id/revise', async (req, res) => {
    const companyId = getCompanyId(req);
    const sourceId = parseInt(req.params.id, 10);
    const { created_by_emp_id, notes } = req.body;
    if (!isValidEmpId(created_by_emp_id)) {
      return res.status(400).json({ success: false, message: 'Valid Employee ID starting with 0 is required.' });
    }

    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();
      const [srcRows] = await conn.query('SELECT * FROM mfg_boms WHERE id = ? AND company_id = ?', [sourceId, companyId]);
      if (srcRows.length === 0) {
        await conn.rollback();
        return res.status(404).json({ success: false, message: 'Source BOM not found.' });
      }
      const src = srcRows[0];
      const [vers] = await conn.query('SELECT version FROM mfg_boms WHERE company_id = ? AND bom_code = ?', [companyId, src.bom_code]);
      let maxMinor = 0;
      for (const v of vers) {
        const m = /v(\d+)\.(\d+)/i.exec(String(v.version));
        if (m) maxMinor = Math.max(maxMinor, parseInt(m[2], 10));
      }
      const nextVersion = `v1.${maxMinor + 1}`;

      await conn.query('UPDATE mfg_boms SET is_active = 0 WHERE company_id = ? AND bom_code = ?', [companyId, src.bom_code]);
      const [ins] = await conn.query(
        `INSERT INTO mfg_boms
          (company_id, bom_code, version, parent_bom_id, finished_product_id, finished_sku, finished_product_name,
           unit, standard_material_cost, standard_labour_cost, standard_overhead_cost, is_active, notes, created_by_emp_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
        [
          companyId, src.bom_code, nextVersion, src.id, src.finished_product_id, src.finished_sku,
          src.finished_product_name, src.unit, src.standard_material_cost, src.standard_labour_cost,
          src.standard_overhead_cost, notes || `Revised from ${src.version}`, created_by_emp_id.trim(),
        ]
      );
      const newBomId = ins.insertId;
      const [items] = await conn.query('SELECT * FROM mfg_bom_items WHERE bom_id = ?', [sourceId]);
      for (const it of items) {
        await conn.query(
          `INSERT INTO mfg_bom_items
            (bom_id, item_type, material_product_id, material_sku, material_name, sub_bom_id, qty_per_unit, unit, scrap_pct, unit_cost, line_cost)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [newBomId, it.item_type, it.material_product_id, it.material_sku, it.material_name, it.sub_bom_id, it.qty_per_unit, it.unit, it.scrap_pct, it.unit_cost, it.line_cost]
        );
      }

      await conn.commit();
      res.status(201).json({ success: true, id: newBomId, bom_code: src.bom_code, version: nextVersion, message: `Revision ${src.bom_code} (${nextVersion}) created.` });
    } catch (err) {
      await conn.rollback();
      res.status(500).json({ success: false, message: err.message });
    } finally {
      conn.release();
    }
  });

  router.delete('/boms/:id', async (req, res) => {
    const bomId = parseInt(req.params.id, 10);
    try {
      const [used] = await pool.query('SELECT COUNT(*) AS cnt FROM mfg_work_orders WHERE bom_id = ?', [bomId]);
      if (toNum(used[0]?.cnt) > 0) {
        return res.status(409).json({ success: false, message: 'Cannot delete BOM linked to existing Work Orders.' });
      }
      await pool.query('DELETE FROM mfg_boms WHERE id = ?', [bomId]);
      res.json({ success: true, message: 'BOM deleted.' });
    } catch (err) {
      res.status(500).json({ success: false, message: err.message });
    }
  });

  // ==========================================================================
  // 3. PRODUCTION PLANNING & WORK ORDERS + SHORTAGE CHECK -> PURCHASE QUEUE
  // ==========================================================================
  router.post('/work-orders', async (req, res) => {
    const companyId = getCompanyId(req);
    const {
      client_name = '',
      project_id = null,
      project_code = null,
      project_name = null,
      bom_id,
      target_qty,
      start_date,
      due_date,
      priority = 'Normal',
      supervisor_emp_id,
      supervisor_name = '',
      worker_emp_ids = [],
      overhead_cost = 0,
      notes = '',
      custom_stages,
    } = req.body;

    if (!isValidEmpId(supervisor_emp_id)) {
      return res.status(400).json({ success: false, message: 'Supervisor Employee ID must start with 0 (e.g., 028).' });
    }
    const cleanWorkers = Array.isArray(worker_emp_ids)
      ? worker_emp_ids.map((w) => String(w).trim()).filter(Boolean)
      : [];
    for (const wid of cleanWorkers) {
      if (!isValidEmpId(wid)) {
        return res.status(400).json({ success: false, message: `Invalid Worker Employee ID "${wid}". Must start with 0.` });
      }
    }
    if (!bom_id || toNum(target_qty) <= 0 || !start_date || !due_date) {
      return res.status(400).json({ success: false, message: 'BOM, positive Target Qty, Start Date, and Due Date are required.' });
    }

    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();
      const [boms] = await conn.query('SELECT * FROM mfg_boms WHERE id = ? AND company_id = ?', [bom_id, companyId]);
      if (boms.length === 0) {
        await conn.rollback();
        return res.status(404).json({ success: false, message: 'Selected BOM not found.' });
      }
      const bom = boms[0];
      const woCode = await generateNextCode(conn, 'mfg_work_orders', 'wo_code', 'WO', companyId);

      const [ins] = await conn.query(
        `INSERT INTO mfg_work_orders
          (company_id, wo_code, client_name, project_id, project_code, project_name, bom_id, bom_code, bom_version,
           finished_product_id, finished_sku, finished_product_name, unit, target_qty, start_date, due_date,
           priority, status, supervisor_emp_id, supervisor_name, worker_emp_ids, overhead_cost, notes)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Planned', ?, ?, ?, ?, ?)`,
        [
          companyId, woCode, client_name.trim(), project_id, project_code, project_name,
          bom.id, bom.bom_code, bom.version, bom.finished_product_id, bom.finished_sku,
          bom.finished_product_name, bom.unit, r2(target_qty), start_date, due_date,
          priority, supervisor_emp_id.trim(), supervisor_name.trim(),
          JSON.stringify(cleanWorkers), r2(overhead_cost), notes,
        ]
      );
      const woId = ins.insertId;

      const stages =
        Array.isArray(custom_stages) && custom_stages.length > 0
          ? custom_stages
          : ['Cutting', 'Assembly', 'Testing', 'Packing'];
      for (let i = 0; i < stages.length; i++) {
        const st = typeof stages[i] === 'string' ? { stage_name: stages[i] } : stages[i];
        await conn.query(
          `INSERT INTO mfg_wo_operations (work_order_id, step_order, stage_name, planned_hours, labour_rate_per_hr)
           VALUES (?, ?, ?, ?, ?)`,
          [woId, i + 1, st.stage_name, toNum(st.planned_hours, 2), toNum(st.labour_rate_per_hr, 250)]
        );
      }

      await conn.commit();
      res.status(201).json({ success: true, id: woId, wo_code: woCode, message: `Work Order ${woCode} created.` });
    } catch (err) {
      await conn.rollback();
      res.status(500).json({ success: false, message: err.message });
    } finally {
      conn.release();
    }
  });

  router.patch('/work-orders/:id/status', async (req, res) => {
    const woId = parseInt(req.params.id, 10);
    const { status, priority, overhead_cost, notes } = req.body;
    const allowed = ['Planned', 'In Progress', 'On Hold', 'Completed', 'Cancelled'];
    if (status && !allowed.includes(status)) {
      return res.status(400).json({ success: false, message: 'Invalid Work Order status.' });
    }
    try {
      const fields = [];
      const params = [];
      if (status) {
        fields.push('status = ?');
        params.push(status);
        if (status === 'Completed') fields.push('completed_at = NOW()');
      }
      if (priority) {
        fields.push('priority = ?');
        params.push(priority);
      }
      if (overhead_cost !== undefined) {
        fields.push('overhead_cost = ?');
        params.push(r2(overhead_cost));
      }
      if (notes !== undefined) {
        fields.push('notes = ?');
        params.push(notes);
      }
      if (fields.length === 0) return res.json({ success: true });
      params.push(woId);
      await pool.query(`UPDATE mfg_work_orders SET ${fields.join(', ')} WHERE id = ?`, params);
      res.json({ success: true, message: 'Work Order updated.' });
    } catch (err) {
      res.status(500).json({ success: false, message: err.message });
    }
  });

  // Live BOM Material Availability Check (supports preview by bom_id + qty OR existing work_order_id)
  router.get('/work-orders/:id/material-check', async (req, res) => {
    const companyId = getCompanyId(req);
    const woId = parseInt(req.params.id, 10);
    try {
      const [wos] = await pool.query('SELECT * FROM mfg_work_orders WHERE id = ? AND company_id = ?', [woId, companyId]);
      if (wos.length === 0) return res.status(404).json({ success: false, message: 'Work Order not found.' });
      const wo = wos[0];

      const requiredItems = await explodeBomMaterials(pool, wo.bom_id, toNum(wo.target_qty));
      const invMap = await fetchInventoryStockMap(pool, companyId);

      // Include net already issued qty for this WO
      const [issuedRows] = await pool.query(
        `SELECT material_sku,
                SUM(CASE WHEN log_type='ISSUE' THEN qty ELSE -qty END) AS net_issued
         FROM mfg_material_logs WHERE work_order_id = ? GROUP BY material_sku`,
        [woId]
      );
      const issuedMap = new Map(issuedRows.map((r) => [String(r.material_sku).toUpperCase(), toNum(r.net_issued)]));

      const materials = requiredItems.map((it) => {
        const key = it.material_sku.toUpperCase();
        const inv = invMap.get(key);
        const available = toNum(inv?.current_stock);
        const alreadyIssued = r2(issuedMap.get(key) || 0);
        const remainingNeeded = r2(Math.max(it.required_qty - alreadyIssued, 0));
        const shortage = r2(Math.max(remainingNeeded - available, 0));
        return {
          ...it,
          material_product_id: inv?.id || it.material_product_id,
          available_stock: available,
          already_issued: alreadyIssued,
          remaining_needed: remainingNeeded,
          shortage_qty: shortage,
          is_shortage: shortage > 0,
          warehouse_name: inv?.warehouse_name || 'Main Store',
          bin_code: inv?.bin_code || 'TBD',
        };
      });

      res.json({
        success: true,
        wo_code: wo.wo_code,
        has_shortage: materials.some((m) => m.is_shortage),
        materials,
      });
    } catch (err) {
      res.status(500).json({ success: false, message: err.message });
    }
  });

  // 1-Click Auto Purchase Request for Shortages -> pur_queue & inv_stock_requests
  router.post('/work-orders/:id/send-shortage-to-purchase', async (req, res) => {
    const companyId = getCompanyId(req);
    const woId = parseInt(req.params.id, 10);
    const { requested_by_emp_id, requested_by_name = 'Manufacturing Planner', items } = req.body;

    if (!isValidEmpId(requested_by_emp_id)) {
      return res.status(400).json({ success: false, message: 'Valid Employee ID starting with 0 is required.' });
    }

    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();
      const [wos] = await conn.query('SELECT * FROM mfg_work_orders WHERE id = ? AND company_id = ?', [woId, companyId]);
      if (wos.length === 0) {
        await conn.rollback();
        return res.status(404).json({ success: false, message: 'Work Order not found.' });
      }
      const wo = wos[0];

      let shortageItems = Array.isArray(items) ? items : [];
      if (shortageItems.length === 0) {
        const reqs = await explodeBomMaterials(conn, wo.bom_id, toNum(wo.target_qty));
        const invMap = await fetchInventoryStockMap(conn, companyId);
        shortageItems = reqs
          .map((it) => {
            const avail = toNum(invMap.get(it.material_sku.toUpperCase())?.current_stock);
            const shortage = Math.ceil(Math.max(it.required_qty - avail, 0));
            return { ...it, shortage_qty: shortage };
          })
          .filter((it) => it.shortage_qty > 0);
      }

      if (shortageItems.length === 0) {
        await conn.rollback();
        return res.status(400).json({ success: false, message: 'No shortage items found to send to Purchase.' });
      }

      let pushedCount = 0;
      const nowIso = new Date().toISOString();
      const prioLower = String(wo.priority || 'Normal').toLowerCase();

      for (const sh of shortageItems) {
        const qty = Math.ceil(toNum(sh.shortage_qty || sh.qty));
        if (qty <= 0) continue;

        const refId = `MFG-PR-${Date.now()}-${pushedCount}`;
        const remarks = `Auto-Shortage from Manufacturing ${wo.wo_code} (${wo.finished_product_name}) | Emp ID: ${requested_by_emp_id.trim()}`;

        // 1. Insert into Purchase Module Queue (`pur_queue`)
        await dynamicInsert(conn, 'pur_queue', {
          id: refId,
          company_id: companyId,
          request_no: refId,
          pr_no: refId,
          product_id: sh.material_product_id || '',
          sku_code: sh.material_sku,
          sku: sh.material_sku,
          product_name: sh.material_name,
          item_name: sh.material_name,
          category: 'Raw Material',
          quantity: qty,
          requested_qty: qty,
          uom: sh.unit || 'Pcs',
          unit: sh.unit || 'Pcs',
          estimated_unit_price: toNum(sh.unit_cost),
          unit_cost: toNum(sh.unit_cost),
          priority: wo.priority || 'Normal',
          requested_by: `${requested_by_name} (${requested_by_emp_id.trim()})`,
          required_by_date: wo.start_date,
          required_date: wo.start_date,
          purpose: remarks,
          remarks,
          source_module: 'Manufacturing',
          source_ref: wo.wo_code,
          status: 'Pending',
          created_at: nowIso,
        });

        // 2. Also record in inv_product_requests / inv_stock_requests for full cross-module visibility
        await dynamicInsert(conn, 'inv_product_requests', {
          id: refId,
          company_id: companyId,
          request_no: refId,
          product_id: sh.material_product_id || '',
          sku_code: sh.material_sku,
          product_name: sh.material_name,
          category: 'Raw Material',
          warehouse_id: 'WH-MFG',
          warehouse_name: sh.warehouse_name || 'Main Store',
          bin_code: sh.bin_code || 'TBD',
          requested_qty: qty,
          uom: sh.unit || 'Pcs',
          estimated_unit_price: toNum(sh.unit_cost),
          priority: prioLower,
          status: 'pending',
          requested_by: `${requested_by_name} (${requested_by_emp_id.trim()})`,
          required_by_date: wo.start_date,
          remarks,
          created_at: nowIso,
        });

        pushedCount++;
      }

      await conn.commit();
      res.json({
        success: true,
        pushedCount,
        message: `${pushedCount} shortage item(s) sent to Purchase Queue for ${wo.wo_code}.`,
      });
    } catch (err) {
      await conn.rollback();
      res.status(500).json({ success: false, message: err.message });
    } finally {
      conn.release();
    }
  });

  // ==========================================================================
  // 4. PRODUCTION EXECUTION (Material Issue/Return, Operations, Daily Tracking)
  // ==========================================================================
  router.post('/work-orders/:id/materials', async (req, res) => {
    const companyId = getCompanyId(req);
    const woId = parseInt(req.params.id, 10);
    const {
      log_type, // 'ISSUE' or 'RETURN'
      material_product_id,
      material_sku,
      material_name,
      qty,
      unit = 'Pcs',
      unit_cost = 0,
      emp_id,
      handled_by_name = 'Production Operator',
      log_date = todayISO(),
      remarks = '',
      trigger_inventory_request = true,
    } = req.body;

    if (!['ISSUE', 'RETURN'].includes(log_type)) {
      return res.status(400).json({ success: false, message: 'log_type must be ISSUE or RETURN.' });
    }
    if (!isValidEmpId(emp_id)) {
      return res.status(400).json({ success: false, message: 'Employee ID must start with 0 (e.g., 028).' });
    }
    if (!material_sku || toNum(qty) <= 0) {
      return res.status(400).json({ success: false, message: 'Material SKU and positive quantity are required.' });
    }

    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();
      const [wos] = await conn.query('SELECT * FROM mfg_work_orders WHERE id = ? AND company_id = ?', [woId, companyId]);
      if (wos.length === 0) {
        await conn.rollback();
        return res.status(404).json({ success: false, message: 'Work Order not found.' });
      }
      const wo = wos[0];
      const invMap = await fetchInventoryStockMap(conn, companyId);
      const invProd = invMap.get(String(material_sku).trim().toUpperCase());

      const resolvedUnitCost = toNum(unit_cost) > 0 ? toNum(unit_cost) : toNum(invProd?.purchase_price);
      const totalCost = r2(toNum(qty) * resolvedUnitCost);
      const reqRef = `MFG-${log_type === 'ISSUE' ? 'ISS' : 'RET'}-${Date.now()}`;

      // Sync with Inventory Stock Requests (`inv_stock_requests`) so Inventory Manager sees it
      if (trigger_inventory_request && invProd) {
        const isIssue = log_type === 'ISSUE';
        await dynamicInsert(conn, 'inv_stock_requests', {
          id: reqRef,
          company_id: companyId,
          voucher_no: emp_id.trim(),
          type: isIssue ? 'materialIssue' : 'projectReturn',
          product_id: invProd.id,
          sku_code: invProd.sku_code || material_sku,
          product_name: invProd.product_name || material_name,
          category: invProd.category || 'Raw Material',
          uom: invProd.uom || unit,
          warehouse_id: invProd.warehouse_id || 'WH-1',
          warehouse_name: invProd.warehouse_name || 'Main Store',
          bin_code: invProd.bin_code || 'TBD',
          quantity: isIssue ? Math.round(toNum(qty)) : 0,
          good_qty: isIssue ? 0 : Math.round(toNum(qty)),
          damaged_qty: 0,
          unit_cost: resolvedUnitCost,
          priority: 'normal',
          party_or_dept: `Manufacturing (${wo.wo_code})`,
          requested_by: `${handled_by_name} (${emp_id.trim()})`,
          project_id: wo.project_id || null,
          project_name: wo.project_name || wo.wo_code,
          remarks: `${log_type} for ${wo.wo_code} | ${remarks}`.trim(),
          status: 'pending',
          created_at: new Date().toISOString(),
        });
      }

      const [ins] = await conn.query(
        `INSERT INTO mfg_material_logs
          (company_id, work_order_id, wo_code, log_type, material_product_id, material_sku, material_name,
           qty, unit, unit_cost, total_cost, emp_id, handled_by_name, inv_request_ref, log_date, remarks)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          companyId, woId, wo.wo_code, log_type, invProd?.id || material_product_id || null,
          material_sku.trim(), material_name || invProd?.product_name || material_sku,
          toNum(qty), unit, resolvedUnitCost, totalCost, emp_id.trim(), handled_by_name.trim(),
          reqRef, log_date, remarks,
        ]
      );

      // Move Planned WO into In Progress on first material issue
      if (log_type === 'ISSUE' && wo.status === 'Planned') {
        await conn.query("UPDATE mfg_work_orders SET status = 'In Progress' WHERE id = ?", [woId]);
      }

      await conn.commit();
      res.status(201).json({
        success: true,
        id: ins.insertId,
        inv_request_ref: reqRef,
        message: `${log_type === 'ISSUE' ? 'Material Issue' : 'Unused Return'} logged for ${wo.wo_code} & sent to Inventory Stock Requests.`,
      });
    } catch (err) {
      await conn.rollback();
      res.status(500).json({ success: false, message: err.message });
    } finally {
      conn.release();
    }
  });

  router.patch('/operations/:opId', async (req, res) => {
    const opId = parseInt(req.params.opId, 10);
    const { status, operator_emp_id, operator_name, actual_hours, labour_rate_per_hr, remarks } = req.body;
    if (operator_emp_id && !isValidEmpId(operator_emp_id)) {
      return res.status(400).json({ success: false, message: 'Operator Employee ID must start with 0 (e.g., 028).' });
    }
    try {
      const fields = [];
      const params = [];
      if (status) {
        fields.push('status = ?');
        params.push(status);
        if (status === 'In Progress') fields.push('started_at = COALESCE(started_at, NOW())');
        if (status === 'Completed') fields.push('completed_at = NOW()');
      }
      if (operator_emp_id !== undefined) {
        fields.push('operator_emp_id = ?');
        params.push(operator_emp_id ? operator_emp_id.trim() : null);
      }
      if (operator_name !== undefined) {
        fields.push('operator_name = ?');
        params.push(operator_name);
      }
      if (actual_hours !== undefined) {
        fields.push('actual_hours = ?');
        params.push(r2(actual_hours));
      }
      if (labour_rate_per_hr !== undefined) {
        fields.push('labour_rate_per_hr = ?');
        params.push(r2(labour_rate_per_hr));
      }
      if (remarks !== undefined) {
        fields.push('remarks = ?');
        params.push(remarks);
      }
      if (fields.length === 0) return res.json({ success: true });
      params.push(opId);
      await pool.query(`UPDATE mfg_wo_operations SET ${fields.join(', ')} WHERE id = ?`, params);
      res.json({ success: true, message: 'Routing stage updated.' });
    } catch (err) {
      res.status(500).json({ success: false, message: err.message });
    }
  });

  router.post('/work-orders/:id/daily-production', async (req, res) => {
    const companyId = getCompanyId(req);
    const woId = parseInt(req.params.id, 10);
    const {
      entry_date = todayISO(),
      stage_name = 'Assembly',
      produced_qty = 0,
      rejected_qty = 0,
      rework_qty = 0,
      scrap_qty = 0,
      operator_emp_id,
      operator_name = '',
      remarks = '',
    } = req.body;

    if (!isValidEmpId(operator_emp_id)) {
      return res.status(400).json({ success: false, message: 'Operator Employee ID must start with 0 (e.g., 028).' });
    }
    if (toNum(produced_qty) <= 0 && toNum(rejected_qty) <= 0 && toNum(rework_qty) <= 0 && toNum(scrap_qty) <= 0) {
      return res.status(400).json({ success: false, message: 'Enter at least one positive quantity.' });
    }

    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();
      const [wos] = await conn.query('SELECT * FROM mfg_work_orders WHERE id = ? AND company_id = ?', [woId, companyId]);
      if (wos.length === 0) {
        await conn.rollback();
        return res.status(404).json({ success: false, message: 'Work Order not found.' });
      }
      const wo = wos[0];

      await conn.query(
        `INSERT INTO mfg_daily_production
          (company_id, work_order_id, wo_code, entry_date, stage_name, produced_qty, rejected_qty, rework_qty, scrap_qty, operator_emp_id, operator_name, remarks)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          companyId, woId, wo.wo_code, entry_date, stage_name,
          r2(produced_qty), r2(rejected_qty), r2(rework_qty), r2(scrap_qty),
          operator_emp_id.trim(), operator_name.trim(), remarks,
        ]
      );

      const [sums] = await conn.query(
        `SELECT COALESCE(SUM(produced_qty), 0) AS prod,
                COALESCE(SUM(rejected_qty), 0) AS rej,
                COALESCE(SUM(rework_qty), 0) AS rew,
                COALESCE(SUM(scrap_qty), 0) AS scr
         FROM mfg_daily_production WHERE work_order_id = ?`,
        [woId]
      );
      const totalProd = r2(sums[0].prod);
      const progressPct = Math.min(r2((totalProd / Math.max(toNum(wo.target_qty), 1)) * 100), 100);
      const nextStatus = wo.status === 'Planned' ? 'In Progress' : wo.status;

      await conn.query(
        `UPDATE mfg_work_orders
         SET produced_qty = ?, rejected_qty = ?, rework_qty = ?, scrap_qty = ?, progress_pct = ?, status = ?
         WHERE id = ?`,
        [totalProd, r2(sums[0].rej), r2(sums[0].rew), r2(sums[0].scr), progressPct, nextStatus, woId]
      );

      await conn.commit();
      res.status(201).json({ success: true, progress_pct: progressPct, message: `Daily production logged (${progressPct}% complete).` });
    } catch (err) {
      await conn.rollback();
      res.status(500).json({ success: false, message: err.message });
    } finally {
      conn.release();
    }
  });

  // ==========================================================================
  // 5. QUALITY CONTROL (Checklists + In-Process & Final Inspections)
  // ==========================================================================
  router.post('/qc-checklists', async (req, res) => {
    const companyId = getCompanyId(req);
    const { finished_sku, finished_product_name, check_title, specification = '', is_mandatory = 1 } = req.body;
    if (!finished_sku || !check_title) {
      return res.status(400).json({ success: false, message: 'Product SKU and Check Title are required.' });
    }
    try {
      const [ins] = await pool.query(
        `INSERT INTO mfg_qc_checklists (company_id, finished_sku, finished_product_name, check_title, specification, is_mandatory)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [companyId, finished_sku.trim(), (finished_product_name || finished_sku).trim(), check_title.trim(), specification.trim(), is_mandatory ? 1 : 0]
      );
      res.status(201).json({ success: true, id: ins.insertId, message: 'QC checklist item added.' });
    } catch (err) {
      res.status(500).json({ success: false, message: err.message });
    }
  });

  router.delete('/qc-checklists/:id', async (req, res) => {
    try {
      await pool.query('DELETE FROM mfg_qc_checklists WHERE id = ?', [parseInt(req.params.id, 10)]);
      res.json({ success: true, message: 'Checklist item deleted.' });
    } catch (err) {
      res.status(500).json({ success: false, message: err.message });
    }
  });

  router.post('/qc-inspections', async (req, res) => {
    const companyId = getCompanyId(req);
    const {
      work_order_id,
      inspection_type = 'Final',
      result,
      inspected_qty,
      passed_qty = 0,
      failed_qty = 0,
      rework_qty = 0,
      checklist_results = [],
      defect_category = '',
      defect_reason = '',
      inspector_emp_id,
      inspector_name = '',
      inspection_date = todayISO(),
      remarks = '',
    } = req.body;

    if (!isValidEmpId(inspector_emp_id)) {
      return res.status(400).json({ success: false, message: 'QC Inspector Employee ID must start with 0 (e.g., 028).' });
    }
    if (!work_order_id || !['Pass', 'Fail'].includes(result) || toNum(inspected_qty) <= 0) {
      return res.status(400).json({ success: false, message: 'Work Order, Result (Pass/Fail), and positive Inspected Qty are required.' });
    }

    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();
      const [wos] = await conn.query('SELECT * FROM mfg_work_orders WHERE id = ? AND company_id = ?', [work_order_id, companyId]);
      if (wos.length === 0) {
        await conn.rollback();
        return res.status(404).json({ success: false, message: 'Work Order not found.' });
      }
      const wo = wos[0];
      const qcCode = await generateNextCode(conn, 'mfg_qc_inspections', 'qc_code', 'QC', companyId);

      const [ins] = await conn.query(
        `INSERT INTO mfg_qc_inspections
          (company_id, qc_code, work_order_id, wo_code, finished_sku, finished_product_name, inspection_type,
           result, inspected_qty, passed_qty, failed_qty, rework_qty, checklist_results, defect_category,
           defect_reason, inspector_emp_id, inspector_name, inspection_date, remarks)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          companyId, qcCode, wo.id, wo.wo_code, wo.finished_sku, wo.finished_product_name, inspection_type,
          result, r2(inspected_qty), r2(passed_qty), r2(failed_qty), r2(rework_qty),
          JSON.stringify(checklist_results), defect_category, defect_reason,
          inspector_emp_id.trim(), inspector_name.trim(), inspection_date, remarks,
        ]
      );

      if (inspection_type === 'Final') {
        const [qcSums] = await conn.query(
          `SELECT COALESCE(SUM(passed_qty), 0) AS total_passed
           FROM mfg_qc_inspections WHERE work_order_id = ? AND inspection_type = 'Final'`,
          [wo.id]
        );
        await conn.query('UPDATE mfg_work_orders SET qc_passed_qty = ? WHERE id = ?', [r2(qcSums[0].total_passed), wo.id]);
      }

      await conn.commit();
      res.status(201).json({ success: true, id: ins.insertId, qc_code: qcCode, message: `QC Inspection ${qcCode} (${result}) recorded.` });
    } catch (err) {
      await conn.rollback();
      res.status(500).json({ success: false, message: err.message });
    } finally {
      conn.release();
    }
  });

  // ==========================================================================
  // 6. FINISHED GOODS RECEIPT (POSTS TO INVENTORY + STOCK LEDGER) & COSTING
  // ==========================================================================
  router.get('/work-orders/:id/costing', async (req, res) => {
    const companyId = getCompanyId(req);
    const woId = parseInt(req.params.id, 10);
    try {
      const [wos] = await pool.query('SELECT * FROM mfg_work_orders WHERE id = ? AND company_id = ?', [woId, companyId]);
      if (wos.length === 0) return res.status(404).json({ success: false, message: 'Work Order not found.' });
      const costing = await computeWorkOrderCosting(pool, wos[0]);
      res.json({ success: true, costing });
    } catch (err) {
      res.status(500).json({ success: false, message: err.message });
    }
  });

  router.post('/finished-goods', async (req, res) => {
    const companyId = getCompanyId(req);
    const {
      work_order_id,
      received_qty,
      serial_start = '',
      serial_end = '',
      packing_type = 'Standard Box',
      boxes_count = 1,
      packing_notes = '',
      overhead_cost,
      received_by_emp_id,
      received_by_name = 'Store Manager',
      received_date = todayISO(),
    } = req.body;

    if (!isValidEmpId(received_by_emp_id)) {
      return res.status(400).json({ success: false, message: 'Receiver Employee ID must start with 0 (e.g., 028).' });
    }
    if (!work_order_id || toNum(received_qty) <= 0) {
      return res.status(400).json({ success: false, message: 'Work Order and positive Received Qty are required.' });
    }

    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();
      const [wos] = await conn.query('SELECT * FROM mfg_work_orders WHERE id = ? AND company_id = ?', [work_order_id, companyId]);
      if (wos.length === 0) {
        await conn.rollback();
        return res.status(404).json({ success: false, message: 'Work Order not found.' });
      }
      const wo = wos[0];

      const pendingToReceive = r2(toNum(wo.qc_passed_qty) - toNum(wo.finished_received_qty));
      if (toNum(received_qty) > pendingToReceive) {
        await conn.rollback();
        return res.status(400).json({
          success: false,
          message: `Only ${pendingToReceive} Final QC-passed unit(s) are eligible for Finished Goods receipt.`,
        });
      }

      if (overhead_cost !== undefined) {
        await conn.query('UPDATE mfg_work_orders SET overhead_cost = ? WHERE id = ?', [r2(overhead_cost), wo.id]);
        wo.overhead_cost = r2(overhead_cost);
      }

      const costing = await computeWorkOrderCosting(conn, wo);
      const batchCode = await generateNextCode(conn, 'mfg_finished_goods', 'batch_code', 'BATCH', companyId);

      // 1. Save Finished Goods Batch & Costing Snapshot
      const [ins] = await conn.query(
        `INSERT INTO mfg_finished_goods
          (company_id, batch_code, work_order_id, wo_code, finished_product_id, finished_sku, finished_product_name,
           unit, received_qty, serial_start, serial_end, packing_type, boxes_count, packing_notes,
           material_cost, labour_cost, overhead_cost, total_cost, cost_per_unit, standard_total_cost, cost_variance,
           received_by_emp_id, received_by_name, received_date, posted_to_inventory)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
        [
          companyId, batchCode, wo.id, wo.wo_code, wo.finished_product_id, wo.finished_sku, wo.finished_product_name,
          wo.unit, r2(received_qty), serial_start, serial_end, packing_type, parseInt(boxes_count, 10) || 1, packing_notes,
          costing.material_cost, costing.labour_cost, costing.overhead_cost, costing.total_cost, costing.cost_per_unit,
          costing.standard_total_cost, costing.cost_variance, received_by_emp_id.trim(), received_by_name.trim(), received_date,
        ]
      );

      // 2. Atomically Add Finished Goods Stock into Inventory (`inv_products`) & Stock Ledger (`inv_transactions`)
      const invMap = await fetchInventoryStockMap(conn, companyId);
      const invProd = invMap.get(String(wo.finished_sku).trim().toUpperCase());
      if (invProd) {
        const addedQty = Math.round(toNum(received_qty));
        const newBalance = Math.round(toNum(invProd.current_stock)) + addedQty;
        await conn.query('UPDATE inv_products SET current_stock = ? WHERE id = ?', [newBalance, invProd.id]);

        await dynamicInsert(conn, 'inv_transactions', {
          id: `TXN-MFG-${Date.now()}`,
          company_id: companyId,
          product_id: invProd.id,
          sku_code: invProd.sku_code || wo.finished_sku,
          product_name: invProd.product_name || wo.finished_product_name,
          warehouse_id: invProd.warehouse_id || 'WH-1',
          warehouse_name: invProd.warehouse_name || 'Main Store',
          bin_code: invProd.bin_code || 'FG-BIN',
          type: 'inwardGrn',
          quantity_changed: addedQty,
          balance_after: newBalance,
          unit_cost: costing.cost_per_unit,
          reference_doc_no: `MFG-IN-${batchCode}`,
          supplier_or_dept: `Manufacturing (${wo.wo_code})`,
          handled_by: `${received_by_name.trim()} (${received_by_emp_id.trim()})`,
          remarks: `Batch ${batchCode} | Serial: ${serial_start || '-'} to ${serial_end || '-'} | Packing: ${packing_type}`,
          timestamp: new Date().toISOString(),
        });
      }

      // 3. Update Work Order Received Qty & Mark Completed when Target met
      const newReceived = r2(toNum(wo.finished_received_qty) + toNum(received_qty));
      const isDone = newReceived >= toNum(wo.target_qty);
      await conn.query(
        `UPDATE mfg_work_orders
         SET finished_received_qty = ?,
             status = CASE WHEN ? THEN 'Completed' ELSE status END,
             completed_at = CASE WHEN ? THEN NOW() ELSE completed_at END
         WHERE id = ?`,
        [newReceived, isDone ? 1 : 0, isDone ? 1 : 0, wo.id]
      );

      await conn.commit();
      res.status(201).json({
        success: true,
        id: ins.insertId,
        batch_code: batchCode,
        message: `Batch ${batchCode} (+${received_qty} ${wo.unit}) posted to Inventory Stock & Ledger.`,
      });
    } catch (err) {
      await conn.rollback();
      res.status(500).json({ success: false, message: err.message });
    } finally {
      conn.release();
    }
  });

  // ==========================================================================
  // 7. MANUFACTURING REPORTS (All 6 Analytical Views)
  // ==========================================================================
  router.get('/reports', async (req, res) => {
    const companyId = getCompanyId(req);
    const { from, to, sku, project_code, status } = req.query;
    try {
      const conds = ['company_id = ?'];
      const params = [companyId];
      if (from) { conds.push('start_date >= ?'); params.push(from); }
      if (to) { conds.push('due_date <= ?'); params.push(to); }
      if (sku && sku !== 'All') { conds.push('finished_sku = ?'); params.push(sku); }
      if (project_code && project_code !== 'All') { conds.push('project_code = ?'); params.push(project_code); }
      if (status && status !== 'All') { conds.push('status = ?'); params.push(status); }

      const [workOrders] = await pool.query(
        `SELECT * FROM mfg_work_orders WHERE ${conds.join(' AND ')} ORDER BY id DESC`,
        params
      );

      const today = todayISO();
      const pendingDelayed = workOrders
        .filter((w) => ['Planned', 'In Progress', 'On Hold'].includes(w.status))
        .map((w) => ({
          ...w,
          is_delayed: String(w.due_date).slice(0, 10) < today,
        }));

      const [consumption] = await pool.query(
        `SELECT material_sku, material_name, unit,
                SUM(CASE WHEN log_type='ISSUE' THEN qty ELSE 0 END) AS issued_qty,
                SUM(CASE WHEN log_type='RETURN' THEN qty ELSE 0 END) AS returned_qty,
                SUM(CASE WHEN log_type='ISSUE' THEN total_cost ELSE -total_cost END) AS net_cost
         FROM mfg_material_logs WHERE company_id = ?
         GROUP BY material_sku, material_name, unit`,
        [companyId]
      );

      const [defects] = await pool.query(
        `SELECT wo_code, finished_sku, finished_product_name, inspection_type, result,
                inspected_qty, passed_qty, failed_qty, rework_qty, defect_category, defect_reason,
                inspector_emp_id, inspection_date
         FROM mfg_qc_inspections WHERE company_id = ? AND (failed_qty > 0 OR rework_qty > 0 OR result = 'Fail')
         ORDER BY id DESC`,
        [companyId]
      );

      const [costingRows] = await pool.query(
        'SELECT * FROM mfg_finished_goods WHERE company_id = ? ORDER BY id DESC',
        [companyId]
      );

      // Project-wise aggregation
      const projMap = new Map();
      for (const w of workOrders) {
        const key = w.project_name || 'Unassigned / General Stock';
        if (!projMap.has(key)) {
          projMap.set(key, { project_name: key, project_code: w.project_code || '-', wo_count: 0, target_qty: 0, produced_qty: 0, qc_passed_qty: 0, scrap_qty: 0 });
        }
        const agg = projMap.get(key);
        agg.wo_count += 1;
        agg.target_qty = r2(agg.target_qty + toNum(w.target_qty));
        agg.produced_qty = r2(agg.produced_qty + toNum(w.produced_qty));
        agg.qc_passed_qty = r2(agg.qc_passed_qty + toNum(w.qc_passed_qty));
        agg.scrap_qty = r2(agg.scrap_qty + toNum(w.scrap_qty));
      }

      res.json({
        success: true,
        productionReport: workOrders,
        materialConsumption: consumption,
        pendingDelayed,
        rejectionDefects: defects,
        costPerUnit: costingRows,
        projectWise: Array.from(projMap.values()),
      });
    } catch (err) {
      res.status(500).json({ success: false, message: err.message });
    }
  });

  return router;
}

module.exports = { createManufacturingRouter, initManufacturingTables };
