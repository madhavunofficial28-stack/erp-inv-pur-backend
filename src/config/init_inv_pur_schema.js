const db = require('./db'); // agar ye file src/config/ mein hai toh './db' sahi hai

async function initInvPurSchema(connection) {
  const conn = connection || db;

  const ddls = [
    // 1. CATEGORIES
    `CREATE TABLE IF NOT EXISTS inv_categories (
      id VARCHAR(64) PRIMARY KEY,
      company_id INT NOT NULL DEFAULT 1,
      category_code VARCHAR(50) NOT NULL,
      name VARCHAR(120) NOT NULL,
      description TEXT NULL,
      status VARCHAR(20) NOT NULL DEFAULT 'Active',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_inv_cat_company (company_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

    // 2. SUB-CATEGORIES
    `CREATE TABLE IF NOT EXISTS inv_sub_categories (
      id INT AUTO_INCREMENT PRIMARY KEY,
      company_id INT NOT NULL DEFAULT 1,
      category_name VARCHAR(120) NOT NULL,
      sub_category_name VARCHAR(120) NOT NULL,
      UNIQUE KEY uk_inv_subcat (company_id, category_name, sub_category_name)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

    // 3. WAREHOUSES
    `CREATE TABLE IF NOT EXISTS inv_warehouses (
      id VARCHAR(64) PRIMARY KEY,
      company_id INT NOT NULL DEFAULT 1,
      warehouse_code VARCHAR(50) NOT NULL,
      name VARCHAR(150) NOT NULL,
      type VARCHAR(100) NOT NULL DEFAULT 'General Store',
      manager_name VARCHAR(120) NULL,
      max_capacity INT NOT NULL DEFAULT 2000,
      status VARCHAR(20) NOT NULL DEFAULT 'Active',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_inv_wh_company (company_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

    // 4. WAREHOUSE BINS
    `CREATE TABLE IF NOT EXISTS inv_bins (
      id VARCHAR(64) PRIMARY KEY,
      company_id INT NOT NULL DEFAULT 1,
      warehouse_id VARCHAR(64) NOT NULL,
      zone_code VARCHAR(40) NOT NULL DEFAULT 'Z1',
      rack_code VARCHAR(40) NOT NULL DEFAULT 'R01',
      bin_code VARCHAR(60) NOT NULL DEFAULT 'B01',
      capacity_units INT NOT NULL DEFAULT 500,
      INDEX idx_inv_bin_wh (warehouse_id),
      CONSTRAINT fk_inv_bin_wh FOREIGN KEY (warehouse_id)
        REFERENCES inv_warehouses(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

    // 5. PRODUCTS (PRODUCT MASTER)
    `CREATE TABLE IF NOT EXISTS inv_products (
      id VARCHAR(64) PRIMARY KEY,
      company_id INT NOT NULL DEFAULT 1,
      sku_code VARCHAR(80) NOT NULL,
      product_name VARCHAR(200) NOT NULL,
      category VARCHAR(120) NOT NULL DEFAULT 'Raw Material',
      sub_category VARCHAR(120) NOT NULL DEFAULT 'General',
      uom VARCHAR(30) NOT NULL DEFAULT 'Pcs',
      warehouse_id VARCHAR(64) NULL,
      warehouse_name VARCHAR(150) NULL,
      bin_id VARCHAR(64) NULL,
      bin_code VARCHAR(80) NULL,
      purchase_price DECIMAL(15,2) NOT NULL DEFAULT 0.00,
      selling_price DECIMAL(15,2) NOT NULL DEFAULT 0.00,
      min_reorder_level INT NOT NULL DEFAULT 10,
      current_stock INT NOT NULL DEFAULT 0,
      expiry_date DATETIME NULL,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      INDEX idx_inv_prod_company (company_id),
      INDEX idx_inv_prod_sku (company_id, sku_code)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

    // 6. STOCK LEDGER TRANSACTIONS
    `CREATE TABLE IF NOT EXISTS inv_transactions (
      id VARCHAR(64) PRIMARY KEY,
      company_id INT NOT NULL DEFAULT 1,
      txn_code VARCHAR(80) NOT NULL,
      product_id VARCHAR(64) NOT NULL,
      sku_code VARCHAR(80) NOT NULL,
      product_name VARCHAR(200) NOT NULL,
      uom VARCHAR(30) NOT NULL DEFAULT 'Pcs',
      warehouse_id VARCHAR(64) NULL,
      warehouse_name VARCHAR(150) NULL,
      bin_code VARCHAR(80) NULL,
      txn_type VARCHAR(30) NOT NULL DEFAULT 'INWARD_GRN',
      quantity_changed INT NOT NULL DEFAULT 0,
      running_balance INT NOT NULL DEFAULT 0,
      unit_cost DECIMAL(15,2) NOT NULL DEFAULT 0.00,
      reference_doc_no VARCHAR(100) NULL,
      supplier_or_department VARCHAR(180) NULL,
      requested_by VARCHAR(120) NULL,
      remarks TEXT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_inv_txn_company (company_id, created_at),
      INDEX idx_inv_txn_sku (sku_code)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

    // 7. PRODUCT REQUESTS (INVENTORY -> PURCHASE REQUISITION)
    `CREATE TABLE IF NOT EXISTS inv_product_requests (
      id VARCHAR(64) PRIMARY KEY,
      company_id INT NOT NULL DEFAULT 1,
      request_no VARCHAR(80) NOT NULL,
      product_id VARCHAR(64) NOT NULL,
      sku_code VARCHAR(80) NOT NULL,
      product_name VARCHAR(200) NOT NULL,
      category VARCHAR(120) NOT NULL DEFAULT 'Raw Material',
      warehouse_id VARCHAR(64) NULL,
      warehouse_name VARCHAR(150) NULL,
      bin_code VARCHAR(80) NULL,
      requested_qty INT NOT NULL DEFAULT 1,
      uom VARCHAR(30) NOT NULL DEFAULT 'Pcs',
      estimated_unit_price DECIMAL(15,2) NOT NULL DEFAULT 0.00,
      priority VARCHAR(20) NOT NULL DEFAULT 'normal',
      status VARCHAR(30) NOT NULL DEFAULT 'pending',
      requested_by VARCHAR(120) NOT NULL,
      required_by_date DATETIME NOT NULL,
      remarks TEXT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_inv_pr_company (company_id, status)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

    // 8. STOCK APPROVAL REQUESTS (ISSUE / DAMAGE / RETURN / MATERIAL REQUEST)
    `CREATE TABLE IF NOT EXISTS inv_stock_requests (
      id VARCHAR(64) PRIMARY KEY,
      company_id INT NOT NULL DEFAULT 1,
      voucher_no VARCHAR(80) NOT NULL,
      type VARCHAR(30) NOT NULL,
      product_id VARCHAR(64) NULL,
      sku_code VARCHAR(80) NOT NULL,
      product_name VARCHAR(200) NOT NULL,
      category VARCHAR(120) NOT NULL DEFAULT 'Raw Material',
      uom VARCHAR(30) NOT NULL DEFAULT 'Pcs',
      warehouse_id VARCHAR(64) NULL,
      warehouse_name VARCHAR(150) NULL,
      bin_code VARCHAR(80) NULL,
      quantity INT NOT NULL DEFAULT 0,
      good_qty INT NOT NULL DEFAULT 0,
      damaged_qty INT NOT NULL DEFAULT 0,
      unit_cost DECIMAL(15,2) NOT NULL DEFAULT 0.00,
      priority VARCHAR(20) NOT NULL DEFAULT 'normal',
      required_by_date DATETIME NULL,
      party_or_dept VARCHAR(150) NULL,
      requested_by VARCHAR(120) NOT NULL,
      project_id VARCHAR(64) NULL,
      project_name VARCHAR(180) NULL,
      remarks TEXT NULL,
      status VARCHAR(20) NOT NULL DEFAULT 'pending',
      rejection_reason TEXT NULL,
      forwarded_pr_no VARCHAR(80) NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      actioned_at DATETIME NULL,
      INDEX idx_inv_sreq_company (company_id, status)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

    // 9. INVENTORY PROJECTS (WITH FUTURE LINK TO TEAMMATE'S project TABLE)
    `CREATE TABLE IF NOT EXISTS inv_projects (
      id VARCHAR(64) PRIMARY KEY,
      company_id INT NOT NULL DEFAULT 1,
      erp_project_id INT NULL,
      project_code VARCHAR(60) NOT NULL,
      name VARCHAR(180) NOT NULL,
      client_or_site VARCHAR(180) NULL,
      manager_name VARCHAR(120) NULL,
      start_date DATETIME NOT NULL,
      status VARCHAR(20) NOT NULL DEFAULT 'active',
      remarks TEXT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_inv_prj_company (company_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

    // 10. PROJECT MATERIAL LOGS
    `CREATE TABLE IF NOT EXISTS inv_project_material_logs (
      id VARCHAR(64) PRIMARY KEY,
      company_id INT NOT NULL DEFAULT 1,
      txn_no VARCHAR(80) NOT NULL,
      project_id VARCHAR(64) NOT NULL,
      type VARCHAR(30) NOT NULL DEFAULT 'materialIssue',
      product_id VARCHAR(64) NULL,
      sku_code VARCHAR(80) NOT NULL,
      product_name VARCHAR(200) NOT NULL,
      uom VARCHAR(30) NOT NULL DEFAULT 'Pcs',
      quantity INT NOT NULL DEFAULT 0,
      unit_cost DECIMAL(15,2) NOT NULL DEFAULT 0.00,
      handled_by VARCHAR(120) NULL,
      log_date DATETIME NOT NULL,
      remarks TEXT NULL,
      INDEX idx_inv_plog_prj (project_id),
      CONSTRAINT fk_inv_plog_prj FOREIGN KEY (project_id)
        REFERENCES inv_projects(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

    // 11. PURCHASE VENDORS (WITH PINCODE)
    `CREATE TABLE IF NOT EXISTS pur_vendors (
      id VARCHAR(64) PRIMARY KEY,
      company_id INT NOT NULL DEFAULT 1,
      vendor_code VARCHAR(50) NOT NULL,
      name VARCHAR(180) NOT NULL,
      contact_person VARCHAR(120) NOT NULL,
      phone VARCHAR(40) NOT NULL,
      email VARCHAR(120) NULL,
      gstin VARCHAR(30) NULL,
      address TEXT NULL,
      pincode VARCHAR(20) NULL,
      payment_terms VARCHAR(60) NOT NULL DEFAULT 'Net 30',
      status VARCHAR(20) NOT NULL DEFAULT 'Active',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_pur_vnd_company (company_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

    // 12. PURCHASE QUEUE (SENT FROM REQUISITION)
    `CREATE TABLE IF NOT EXISTS pur_queue (
      id VARCHAR(64) PRIMARY KEY,
      company_id INT NOT NULL DEFAULT 1,
      request_no VARCHAR(80) NOT NULL,
      product_id VARCHAR(64) NOT NULL,
      sku_code VARCHAR(80) NOT NULL,
      product_name VARCHAR(200) NOT NULL,
      category VARCHAR(120) NOT NULL DEFAULT 'Raw Material',
      warehouse_id VARCHAR(64) NULL,
      warehouse_name VARCHAR(150) NULL,
      bin_code VARCHAR(80) NULL,
      requested_qty INT NOT NULL DEFAULT 1,
      uom VARCHAR(30) NOT NULL DEFAULT 'Pcs',
      estimated_unit_price DECIMAL(15,2) NOT NULL DEFAULT 0.00,
      priority VARCHAR(20) NOT NULL DEFAULT 'normal',
      status VARCHAR(30) NOT NULL DEFAULT 'poCreated',
      requested_by VARCHAR(120) NOT NULL,
      required_by_date DATETIME NOT NULL,
      remarks TEXT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_pur_q_company (company_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

    // 13. PURCHASE ORDERS
    `CREATE TABLE IF NOT EXISTS pur_orders (
      id VARCHAR(64) PRIMARY KEY,
      company_id INT NOT NULL DEFAULT 1,
      po_number VARCHAR(80) NOT NULL,
      linked_request_id VARCHAR(64) NULL,
      linked_request_no VARCHAR(80) NULL,
      product_id VARCHAR(64) NOT NULL,
      sku_code VARCHAR(80) NOT NULL,
      product_name VARCHAR(200) NOT NULL,
      category VARCHAR(120) NOT NULL DEFAULT 'Raw Material',
      warehouse_name VARCHAR(150) NULL,
      bin_code VARCHAR(80) NULL,
      quantity INT NOT NULL DEFAULT 1,
      uom VARCHAR(30) NOT NULL DEFAULT 'Pcs',
      purchase_mode VARCHAR(20) NOT NULL DEFAULT 'popOffline',
      pop_price DECIMAL(15,2) NOT NULL DEFAULT 0.00,
      online_price DECIMAL(15,2) NOT NULL DEFAULT 0.00,
      final_unit_cost DECIMAL(15,2) NOT NULL DEFAULT 0.00,
      company_or_store_name VARCHAR(180) NOT NULL,
      product_link TEXT NULL,
      recipient_name VARCHAR(120) NOT NULL,
      expected_arrival_date DATETIME NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      remarks TEXT NULL,
      approval_status VARCHAR(20) NOT NULL DEFAULT 'approved',
      approval_date DATETIME NULL,
      rejection_reason TEXT NULL,
      is_received_in_inventory TINYINT(1) NOT NULL DEFAULT 0,
      received_date DATETIME NULL,
      is_rejected_by_inventory TINYINT(1) NOT NULL DEFAULT 0,
      inventory_rejected_by VARCHAR(120) NULL,
      inventory_rejection_reason TEXT NULL,
      inventory_rejection_date DATETIME NULL,
      INDEX idx_pur_po_company (company_id, created_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

    // 14. PURCHASE REQUISITION REJECTIONS
    `CREATE TABLE IF NOT EXISTS pur_request_rejections (
      request_id VARCHAR(64) PRIMARY KEY,
      company_id INT NOT NULL DEFAULT 1,
      rejected_by VARCHAR(120) NOT NULL,
      reason TEXT NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_pur_rej_company (company_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  ];

  for (const sql of ddls) {
    await conn.query(sql);
  }

  // Safe migration: agar pur_vendors pehle se bani hai aur pincode column missing hai
  const [cols] = await conn.query("SHOW COLUMNS FROM pur_vendors LIKE 'pincode'");
  if (cols.length === 0) {
    await conn.query(
      'ALTER TABLE pur_vendors ADD COLUMN pincode VARCHAR(20) NULL AFTER address'
    );
  }

  console.log('✅ All 14 Inventory & Purchase tables verified/created!');
}

module.exports = initInvPurSchema;