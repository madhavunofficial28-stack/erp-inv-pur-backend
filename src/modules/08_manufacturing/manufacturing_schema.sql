-- ============================================================================
-- ERP MANUFACTURING MODULE (08) — MYSQL SCHEMA (Railway MySQL 8+)
-- Safe to execute multiple times; also auto-initialized by initManufacturingTables()
-- ============================================================================

CREATE TABLE IF NOT EXISTS mfg_boms (
    id INT AUTO_INCREMENT PRIMARY KEY,
    company_id INT NOT NULL DEFAULT 1,
    bom_code VARCHAR(32) NOT NULL,
    version VARCHAR(16) NOT NULL DEFAULT 'v1.0',
    parent_bom_id INT NULL,
    finished_product_id VARCHAR(64) NULL,
    finished_sku VARCHAR(64) NOT NULL,
    finished_product_name VARCHAR(255) NOT NULL,
    unit VARCHAR(32) NOT NULL DEFAULT 'Pcs',
    standard_material_cost DECIMAL(14,2) NOT NULL DEFAULT 0.00,
    standard_labour_cost DECIMAL(14,2) NOT NULL DEFAULT 0.00,
    standard_overhead_cost DECIMAL(14,2) NOT NULL DEFAULT 0.00,
    is_active TINYINT(1) NOT NULL DEFAULT 1,
    notes TEXT NULL,
    created_by_emp_id VARCHAR(20) NOT NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    UNIQUE KEY uq_mfg_bom_code_ver (company_id, bom_code, version),
    INDEX idx_mfg_bom_sku (company_id, finished_sku)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS mfg_bom_items (
    id INT AUTO_INCREMENT PRIMARY KEY,
    bom_id INT NOT NULL,
    item_type ENUM('RAW_MATERIAL', 'SUB_ASSEMBLY') NOT NULL DEFAULT 'RAW_MATERIAL',
    material_product_id VARCHAR(64) NULL,
    material_sku VARCHAR(64) NOT NULL,
    material_name VARCHAR(255) NOT NULL,
    sub_bom_id INT NULL,
    qty_per_unit DECIMAL(14,4) NOT NULL,
    unit VARCHAR(32) NOT NULL DEFAULT 'Pcs',
    scrap_pct DECIMAL(6,2) NOT NULL DEFAULT 0.00,
    unit_cost DECIMAL(14,2) NOT NULL DEFAULT 0.00,
    line_cost DECIMAL(14,2) NOT NULL DEFAULT 0.00,
    CONSTRAINT fk_mfg_bom_items_bom FOREIGN KEY (bom_id)
        REFERENCES mfg_boms(id) ON DELETE CASCADE,
    INDEX idx_mfg_bom_items_bom (bom_id),
    INDEX idx_mfg_bom_items_sku (material_sku)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS mfg_work_orders (
    id INT AUTO_INCREMENT PRIMARY KEY,
    company_id INT NOT NULL DEFAULT 1,
    wo_code VARCHAR(32) NOT NULL,
    client_name VARCHAR(255) NOT NULL DEFAULT '',
    project_id VARCHAR(64) NULL,
    project_code VARCHAR(64) NULL,
    project_name VARCHAR(255) NULL,
    bom_id INT NOT NULL,
    bom_code VARCHAR(32) NOT NULL,
    bom_version VARCHAR(16) NOT NULL DEFAULT 'v1.0',
    finished_product_id VARCHAR(64) NULL,
    finished_sku VARCHAR(64) NOT NULL,
    finished_product_name VARCHAR(255) NOT NULL,
    unit VARCHAR(32) NOT NULL DEFAULT 'Pcs',
    target_qty DECIMAL(14,2) NOT NULL,
    produced_qty DECIMAL(14,2) NOT NULL DEFAULT 0.00,
    qc_passed_qty DECIMAL(14,2) NOT NULL DEFAULT 0.00,
    finished_received_qty DECIMAL(14,2) NOT NULL DEFAULT 0.00,
    rejected_qty DECIMAL(14,2) NOT NULL DEFAULT 0.00,
    rework_qty DECIMAL(14,2) NOT NULL DEFAULT 0.00,
    scrap_qty DECIMAL(14,2) NOT NULL DEFAULT 0.00,
    progress_pct DECIMAL(5,2) NOT NULL DEFAULT 0.00,
    start_date DATE NOT NULL,
    due_date DATE NOT NULL,
    completed_at DATETIME NULL,
    priority ENUM('Normal', 'Urgent', 'Critical') NOT NULL DEFAULT 'Normal',
    status ENUM('Planned', 'In Progress', 'On Hold', 'Completed', 'Cancelled') NOT NULL DEFAULT 'Planned',
    supervisor_emp_id VARCHAR(20) NOT NULL,
    supervisor_name VARCHAR(120) NOT NULL DEFAULT '',
    worker_emp_ids JSON NULL,
    overhead_cost DECIMAL(14,2) NOT NULL DEFAULT 0.00,
    notes TEXT NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    UNIQUE KEY uq_mfg_wo_code (company_id, wo_code),
    INDEX idx_mfg_wo_status (company_id, status),
    INDEX idx_mfg_wo_dates (start_date, due_date)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS mfg_wo_operations (
    id INT AUTO_INCREMENT PRIMARY KEY,
    work_order_id INT NOT NULL,
    step_order INT NOT NULL DEFAULT 1,
    stage_name VARCHAR(100) NOT NULL,
    status ENUM('Pending', 'In Progress', 'Completed') NOT NULL DEFAULT 'Pending',
    operator_emp_id VARCHAR(20) NULL,
    operator_name VARCHAR(120) NULL,
    planned_hours DECIMAL(8,2) NOT NULL DEFAULT 2.00,
    actual_hours DECIMAL(8,2) NOT NULL DEFAULT 0.00,
    labour_rate_per_hr DECIMAL(12,2) NOT NULL DEFAULT 250.00,
    started_at DATETIME NULL,
    completed_at DATETIME NULL,
    remarks TEXT NULL,
    CONSTRAINT fk_mfg_ops_wo FOREIGN KEY (work_order_id)
        REFERENCES mfg_work_orders(id) ON DELETE CASCADE,
    INDEX idx_mfg_ops_wo (work_order_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS mfg_material_logs (
    id INT AUTO_INCREMENT PRIMARY KEY,
    company_id INT NOT NULL DEFAULT 1,
    work_order_id INT NOT NULL,
    wo_code VARCHAR(32) NOT NULL,
    log_type ENUM('ISSUE', 'RETURN') NOT NULL,
    material_product_id VARCHAR(64) NULL,
    material_sku VARCHAR(64) NOT NULL,
    material_name VARCHAR(255) NOT NULL,
    qty DECIMAL(14,4) NOT NULL,
    unit VARCHAR(32) NOT NULL DEFAULT 'Pcs',
    unit_cost DECIMAL(14,2) NOT NULL DEFAULT 0.00,
    total_cost DECIMAL(14,2) NOT NULL DEFAULT 0.00,
    emp_id VARCHAR(20) NOT NULL,
    handled_by_name VARCHAR(120) NOT NULL DEFAULT '',
    inv_request_ref VARCHAR(64) NULL,
    log_date DATE NOT NULL,
    remarks TEXT NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_mfg_mat_wo FOREIGN KEY (work_order_id)
        REFERENCES mfg_work_orders(id) ON DELETE CASCADE,
    INDEX idx_mfg_mat_wo (work_order_id),
    INDEX idx_mfg_mat_sku (material_sku)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS mfg_daily_production (
    id INT AUTO_INCREMENT PRIMARY KEY,
    company_id INT NOT NULL DEFAULT 1,
    work_order_id INT NOT NULL,
    wo_code VARCHAR(32) NOT NULL,
    entry_date DATE NOT NULL,
    stage_name VARCHAR(100) NOT NULL DEFAULT 'Assembly',
    produced_qty DECIMAL(14,2) NOT NULL DEFAULT 0.00,
    rejected_qty DECIMAL(14,2) NOT NULL DEFAULT 0.00,
    rework_qty DECIMAL(14,2) NOT NULL DEFAULT 0.00,
    scrap_qty DECIMAL(14,2) NOT NULL DEFAULT 0.00,
    operator_emp_id VARCHAR(20) NOT NULL,
    operator_name VARCHAR(120) NOT NULL DEFAULT '',
    remarks TEXT NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_mfg_daily_wo FOREIGN KEY (work_order_id)
        REFERENCES mfg_work_orders(id) ON DELETE CASCADE,
    INDEX idx_mfg_daily_wo (work_order_id),
    INDEX idx_mfg_daily_date (entry_date)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS mfg_qc_checklists (
    id INT AUTO_INCREMENT PRIMARY KEY,
    company_id INT NOT NULL DEFAULT 1,
    finished_sku VARCHAR(64) NOT NULL,
    finished_product_name VARCHAR(255) NOT NULL,
    check_title VARCHAR(255) NOT NULL,
    specification VARCHAR(255) NULL,
    is_mandatory TINYINT(1) NOT NULL DEFAULT 1,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_mfg_qc_chk_sku (company_id, finished_sku)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS mfg_qc_inspections (
    id INT AUTO_INCREMENT PRIMARY KEY,
    company_id INT NOT NULL DEFAULT 1,
    qc_code VARCHAR(32) NOT NULL,
    work_order_id INT NOT NULL,
    wo_code VARCHAR(32) NOT NULL,
    finished_sku VARCHAR(64) NOT NULL,
    finished_product_name VARCHAR(255) NOT NULL,
    inspection_type ENUM('In-Process', 'Final') NOT NULL DEFAULT 'Final',
    result ENUM('Pass', 'Fail') NOT NULL,
    inspected_qty DECIMAL(14,2) NOT NULL,
    passed_qty DECIMAL(14,2) NOT NULL DEFAULT 0.00,
    failed_qty DECIMAL(14,2) NOT NULL DEFAULT 0.00,
    rework_qty DECIMAL(14,2) NOT NULL DEFAULT 0.00,
    checklist_results JSON NULL,
    defect_category VARCHAR(120) NULL,
    defect_reason TEXT NULL,
    inspector_emp_id VARCHAR(20) NOT NULL,
    inspector_name VARCHAR(120) NOT NULL DEFAULT '',
    inspection_date DATE NOT NULL,
    remarks TEXT NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    UNIQUE KEY uq_mfg_qc_code (company_id, qc_code),
    CONSTRAINT fk_mfg_qc_wo FOREIGN KEY (work_order_id)
        REFERENCES mfg_work_orders(id) ON DELETE CASCADE,
    INDEX idx_mfg_qc_wo (work_order_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS mfg_finished_goods (
    id INT AUTO_INCREMENT PRIMARY KEY,
    company_id INT NOT NULL DEFAULT 1,
    batch_code VARCHAR(32) NOT NULL,
    work_order_id INT NOT NULL,
    wo_code VARCHAR(32) NOT NULL,
    finished_product_id VARCHAR(64) NULL,
    finished_sku VARCHAR(64) NOT NULL,
    finished_product_name VARCHAR(255) NOT NULL,
    unit VARCHAR(32) NOT NULL DEFAULT 'Pcs',
    received_qty DECIMAL(14,2) NOT NULL,
    serial_start VARCHAR(64) NULL,
    serial_end VARCHAR(64) NULL,
    packing_type VARCHAR(100) NULL,
    boxes_count INT NOT NULL DEFAULT 1,
    packing_notes TEXT NULL,
    material_cost DECIMAL(14,2) NOT NULL DEFAULT 0.00,
    labour_cost DECIMAL(14,2) NOT NULL DEFAULT 0.00,
    overhead_cost DECIMAL(14,2) NOT NULL DEFAULT 0.00,
    total_cost DECIMAL(14,2) NOT NULL DEFAULT 0.00,
    cost_per_unit DECIMAL(14,2) NOT NULL DEFAULT 0.00,
    standard_total_cost DECIMAL(14,2) NOT NULL DEFAULT 0.00,
    cost_variance DECIMAL(14,2) NOT NULL DEFAULT 0.00,
    received_by_emp_id VARCHAR(20) NOT NULL,
    received_by_name VARCHAR(120) NOT NULL DEFAULT '',
    received_date DATE NOT NULL,
    posted_to_inventory TINYINT(1) NOT NULL DEFAULT 1,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    UNIQUE KEY uq_mfg_batch_code (company_id, batch_code),
    CONSTRAINT fk_mfg_fg_wo FOREIGN KEY (work_order_id)
        REFERENCES mfg_work_orders(id) ON DELETE CASCADE,
    INDEX idx_mfg_fg_wo (work_order_id),
    INDEX idx_mfg_fg_sku (finished_sku)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
