const nodemailer = require('nodemailer');

const escapeHtml = (str = '') =>
  String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

const nl2br = (str = '') => escapeHtml(str).replace(/\r?\n/g, '<br/>');

const formatInr = (num) => {
  const val = Number(num) || 0;
  return `₹${val.toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
};

// Safely loads existing MySQL pool without breaking if path/export style differs
let cachedDbPool = undefined;
function getDbPool() {
  if (cachedDbPool !== undefined) return cachedDbPool;
  const candidates = ['../../config/db', '../../config/database', '../../db'];
  for (const modPath of candidates) {
    try {
      const mod = require(modPath);
      if (mod && typeof mod.query === 'function') {
        cachedDbPool = mod;
        return cachedDbPool;
      }
      if (mod && mod.pool && typeof mod.pool.query === 'function') {
        cachedDbPool = mod.pool;
        return cachedDbPool;
      }
      if (mod && mod.db && typeof mod.db.query === 'function') {
        cachedDbPool = mod.db;
        return cachedDbPool;
      }
    } catch (_) {}
  }
  cachedDbPool = null;
  return null;
}

const memoryTemplateStore = new Map();
let templateTableReady = false;

async function ensureTemplateTable(db) {
  if (templateTableReady || !db) return;
  await db.query(`
    CREATE TABLE IF NOT EXISTS purchase_mail_templates (
      company_id VARCHAR(100) NOT NULL PRIMARY KEY,
      template_json LONGTEXT NOT NULL,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    )
  `);
  templateTableReady = true;
}

function getDefaultRfqTemplate() {
  return {
    subject: 'Request for Quote - Please provide pricing for listed items',
    ccEmails: '',
    greeting: 'Greetings from Life Pro Healthcare,',
    openingComment:
      'Please review our requirement below and share your best quotation.',
    tableTitle: '',
    closingNote:
      'Please review the details/attachment and provide your best pricing, lead time, and payment terms for these items.',
    signOff: 'Best regards,',
    signatureCompany: 'Life Pro Healthcare',
    signatureName: '',
    signatureDepartment: '',
    signaturePhone: '',
    attachments: [],
  };
}

function getDefaultFinalPoTemplate() {
  return {
    subject: 'Final Purchase Order - Please confirm items & delivery schedule',
    ccEmails: '',
    greeting: 'Greetings from Life Pro Healthcare,',
    openingComment:
      'Based on your quotation, please confirm acceptance and dispatch schedule for the following purchase order items:',
    tableTitle: '',
    closingNote:
      'Please review the details/attachment and reply to confirm accepted items and expected delivery schedule.',
    signOff: 'Best regards,',
    signatureCompany: 'Life Pro Healthcare',
    signatureName: '',
    signatureDepartment: '',
    signaturePhone: '',
    attachments: [],
  };
}

function sanitizeTemplate(raw = {}, kind = 'rfq') {
  const def =
    kind === 'final_po' ? getDefaultFinalPoTemplate() : getDefaultRfqTemplate();
  const safeStr = (val, fallback = '') =>
    typeof val === 'string' ? val.trim() : fallback;

  const rawAttachments = Array.isArray(raw.attachments) ? raw.attachments : [];
  const attachments = rawAttachments
    .map((a) => {
      const name = String(a?.name || '').trim();
      const base64Content = String(a?.base64Content || a?.content || '')
        .replace(/^data:[^;]+;base64,/, '')
        .trim();
      const sizeBytes = Number(a?.sizeBytes) || 0;
      if (!name || !base64Content) return null;
      return { name, base64Content, sizeBytes };
    })
    .filter(Boolean);

  return {
    subject: safeStr(raw.subject, def.subject) || def.subject,
    ccEmails: safeStr(raw.ccEmails, ''),
    greeting: safeStr(raw.greeting, ''),
    openingComment: safeStr(raw.openingComment, ''),
    tableTitle: safeStr(raw.tableTitle, ''),
    closingNote: safeStr(raw.closingNote, ''),
    signOff: safeStr(raw.signOff, def.signOff),
    signatureCompany: safeStr(raw.signatureCompany, ''),
    signatureName: safeStr(raw.signatureName, ''),
    signatureDepartment: safeStr(raw.signatureDepartment, ''),
    signaturePhone: safeStr(raw.signaturePhone, ''),
    attachments,
  };
}

function getCompanyKey(req) {
  return (
    String(req.companyId || req.headers['x-company-id'] || 'default').trim() ||
    'default'
  );
}

function getTemplateStorageKey(companyId, kind = 'rfq') {
  return kind === 'final_po' ? `${companyId}::final_po` : companyId;
}

async function loadSavedTemplate(companyId, kind = 'rfq') {
  const storageKey = getTemplateStorageKey(companyId, kind);
  const db = getDbPool();
  if (db) {
    try {
      await ensureTemplateTable(db);
      const [rows] = await db.query(
        'SELECT template_json FROM purchase_mail_templates WHERE company_id = ? LIMIT 1',
        [storageKey]
      );
      if (rows && rows.length > 0 && rows[0].template_json) {
        return sanitizeTemplate(JSON.parse(rows[0].template_json), kind);
      }
    } catch (err) {
      console.error(`[MAIL_TEMPLATE_LOAD:${kind}] DB error:`, err.message);
    }
  }
  if (memoryTemplateStore.has(storageKey)) {
    return sanitizeTemplate(memoryTemplateStore.get(storageKey), kind);
  }
  return kind === 'final_po'
    ? getDefaultFinalPoTemplate()
    : getDefaultRfqTemplate();
}

async function persistTemplate(companyId, rawTemplate, kind = 'rfq') {
  const storageKey = getTemplateStorageKey(companyId, kind);
  const template = sanitizeTemplate(rawTemplate, kind);
  memoryTemplateStore.set(storageKey, template);

  const db = getDbPool();
  if (db) {
    await ensureTemplateTable(db);
    await db.query(
      `INSERT INTO purchase_mail_templates (company_id, template_json)
       VALUES (?, ?)
       ON DUPLICATE KEY UPDATE template_json = VALUES(template_json)`,
      [storageKey, JSON.stringify(template)]
    );
  }
  return template;
}

// Parses "Name <a@b.com>, c@d.com" into [{ email, name }] and deduplicates
function parseCcRecipients(ccRaw = '', excludeToEmail = '') {
  const exclude = String(excludeToEmail || '').trim().toLowerCase();
  const seen = new Set();
  const list = [];

  const parts = String(ccRaw || '')
    .split(/[,;\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);

  for (const part of parts) {
    let name = '';
    let email = part;
    const match = part.match(/^(?:"?([^"<]+)"?\s*)?<([^>]+)>$/);
    if (match) {
      name = (match[1] || '').trim();
      email = (match[2] || '').trim();
    }

    const lower = email.toLowerCase();
    if (!email.includes('@') || !email.includes('.')) continue;
    if (lower === exclude || seen.has(lower)) continue;

    seen.add(lower);
    list.push(name ? { email, name } : { email });
  }

  return list;
}

// Supports `"ERP Purchase" <abc@gmail.com>` or plain `abc@gmail.com`
function parseFromAddress() {
  const raw = (
    process.env.SMTP_FROM ||
    process.env.MAIL_FROM_EMAIL ||
    process.env.SMTP_USER ||
    process.env.BREVO_SMTP_USER ||
    ''
  ).trim();

  const defaultName =
    (process.env.MAIL_FROM_NAME || '').trim() || 'ERP Purchase Department';

  const match = raw.match(/^(?:"?([^"<]+)"?\s*)?<([^>]+)>$/);
  if (match) {
    return {
      name: (match[1] || defaultName).trim(),
      email: match[2].trim(),
    };
  }
  return { name: defaultName, email: raw };
}

let cachedTransporter = null;

function getSmtpConfig() {
  const user = (process.env.SMTP_USER || process.env.BREVO_SMTP_USER || '').trim();
  const pass = (process.env.SMTP_PASS || process.env.BREVO_SMTP_PASS || '').trim();
  const host = (
    process.env.SMTP_HOST ||
    (process.env.BREVO_SMTP_USER ? 'smtp-relay.brevo.com' : '')
  ).trim();
  const port = Number(process.env.SMTP_PORT) || 587;

  return { host, port, user, pass };
}

function getNodemailerTransporter() {
  if (cachedTransporter) return cachedTransporter;

  const { host, port, user, pass } = getSmtpConfig();
  if (!host || !user || !pass) return null;

  cachedTransporter = nodemailer.createTransport({
    host,
    port,
    secure: port === 465,
    auth: { user, pass },
  });

  return cachedTransporter;
}

async function sendViaBrevoApi({
  toEmail,
  toName,
  cc = [],
  attachments = [],
  subject,
  html,
  text,
}) {
  const apiKey = (process.env.BREVO_API_KEY || '').trim();
  if (!apiKey) throw new Error('BREVO_API_KEY missing in .env');

  const sender = parseFromAddress();
  if (!sender.email) {
    throw new Error('SMTP_FROM (verified sender email) missing in .env');
  }

  const payload = {
    sender: { name: sender.name, email: sender.email },
    to: [{ email: toEmail, name: toName || toEmail }],
    subject,
    htmlContent: html,
    textContent: text,
  };

  if (Array.isArray(cc) && cc.length > 0) {
    payload.cc = cc;
  }

  if (Array.isArray(attachments) && attachments.length > 0) {
    payload.attachment = attachments.map((a) => ({
      name: a.name,
      content: a.base64Content,
    }));
  }

  const response = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: {
      accept: 'application/json',
      'content-type': 'application/json',
      'api-key': apiKey,
    },
    body: JSON.stringify(payload),
  });

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data.message || `Brevo API failed (${response.status})`);
  }

  return { provider: 'brevo_api', messageId: data.messageId || '' };
}

async function sendViaNodemailer({
  toEmail,
  toName,
  cc = [],
  attachments = [],
  subject,
  html,
  text,
}) {
  const transporter = getNodemailerTransporter();
  if (!transporter) {
    throw new Error('SMTP_HOST / SMTP_USER / SMTP_PASS missing in .env');
  }

  const sender = parseFromAddress();
  const fromHeader =
    (process.env.SMTP_FROM || '').trim() || `"${sender.name}" <${sender.email}>`;

  const mailOptions = {
    from: fromHeader,
    to: toName ? `"${toName}" <${toEmail}>` : toEmail,
    subject,
    text,
    html,
  };

  if (Array.isArray(cc) && cc.length > 0) {
    mailOptions.cc = cc.map((c) =>
      c.name ? `"${c.name}" <${c.email}>` : c.email
    );
  }

  if (Array.isArray(attachments) && attachments.length > 0) {
    mailOptions.attachments = attachments.map((a) => ({
      filename: a.name,
      content: Buffer.from(a.base64Content, 'base64'),
    }));
  }

  const info = await transporter.sendMail(mailOptions);
  return { provider: 'smtp', messageId: info.messageId || '' };
}

async function sendPurchaseMail({
  toEmail,
  toName,
  cc = [],
  attachments = [],
  subject,
  html,
  text,
}) {
  const errors = [];

  // 1. Pehle Brevo HTTPS API try karega (Railway par best chalta hai)
  if ((process.env.BREVO_API_KEY || '').trim()) {
    try {
      return await sendViaBrevoApi({
        toEmail,
        toName,
        cc,
        attachments,
        subject,
        html,
        text,
      });
    } catch (err) {
      console.error('[MAIL] Brevo API failed:', err.message);
      errors.push(`Brevo API: ${err.message}`);
    }
  }

  // 2. Fallback: Nodemailer SMTP
  const smtp = getSmtpConfig();
  if (smtp.host && smtp.user && smtp.pass) {
    try {
      return await sendViaNodemailer({
        toEmail,
        toName,
        cc,
        attachments,
        subject,
        html,
        text,
      });
    } catch (err) {
      console.error('[MAIL] SMTP failed:', err.message);
      errors.push(`SMTP: ${err.message}`);
    }
  }

  if (errors.length > 0) {
    throw new Error(errors.join(' | '));
  }

  throw new Error(
    'Mail credentials missing in .env (set BREVO_API_KEY + SMTP_FROM or SMTP_HOST/USER/PASS)'
  );
}

function buildSignatureBlockHtml(tpl, fallbackName) {
  const lines = [];
  if (tpl.signatureCompany) {
    lines.push(
      `<div style="font-size:16px;font-weight:700;color:#0f766e;margin-bottom:4px;">${escapeHtml(tpl.signatureCompany)}</div>`
    );
  }
  if (tpl.signatureName) {
    lines.push(
      `<div style="font-weight:600;color:#1e293b;">${escapeHtml(tpl.signatureName)}</div>`
    );
  }
  if (tpl.signatureDepartment) {
    lines.push(
      `<div style="color:#475569;">${escapeHtml(tpl.signatureDepartment)}</div>`
    );
  }
  if (tpl.signaturePhone) {
    lines.push(
      `<div style="color:#475569;">${escapeHtml(tpl.signaturePhone)}</div>`
    );
  }
  if (lines.length === 0) {
    lines.push(`<div style="color:#475569;">${escapeHtml(fallbackName)}</div>`);
  }
  return lines.join('');
}

function buildRfqEmailTemplate({ vendorName, items, template }) {
  const sender = parseFromAddress();
  const tpl = sanitizeTemplate(template, 'rfq');

  const greetingLine = tpl.greeting || `Dear ${vendorName},`;
  const openingLine =
    tpl.openingComment ||
    'Please share your best price quotation, GST details, and expected delivery timeline for the following item(s):';
  const closingLine =
    tpl.closingNote ||
    'Kindly reply to this email with your quotation at the earliest.';
  const signOffLine = tpl.signOff || 'Best regards,';

  const totalQty = items.reduce(
    (sum, item) => sum + (Number(item.rfqQty) || 1),
    0
  );

  const tableTitleRow = tpl.tableTitle
    ? `
      <tr>
        <th colspan="3" style="padding:14px 12px;border:1px solid #1e293b;text-align:center;font-size:17px;font-weight:700;color:#0f172a;background:#ffffff;">
          ${escapeHtml(tpl.tableTitle)}
        </th>
      </tr>`
    : '';

  const rowsHtml = items
    .map(
      (item, idx) => `
      <tr>
        <td style="padding:9px 10px;border:1px solid #1e293b;text-align:center;">${idx + 1}</td>
        <td style="padding:9px 12px;border:1px solid #1e293b;font-weight:600;text-align:left;">${escapeHtml(item.productName)}</td>
        <td style="padding:9px 10px;border:1px solid #1e293b;text-align:center;">${Number(item.rfqQty) || 1} ${escapeHtml(item.uom || 'Pcs')}</td>
      </tr>`
    )
    .join('');

  const html = `
    <div style="font-family:Arial,Helvetica,sans-serif;max-width:740px;margin:0 auto;color:#0f172a;font-size:14px;line-height:1.55;">
      <p style="margin:0 0 12px 0;">${nl2br(greetingLine)}</p>
      <p style="margin:0 0 16px 0;">${nl2br(openingLine)}</p>

      <table style="width:100%;border-collapse:collapse;margin:16px 0 18px 0;font-size:14px;">
        <thead>
          ${tableTitleRow}
          <tr style="background:#f8fafc;">
            <th style="padding:9px 10px;border:1px solid #1e293b;width:70px;text-align:center;">Sr. No.</th>
            <th style="padding:9px 12px;border:1px solid #1e293b;text-align:left;">Item Name</th>
            <th style="padding:9px 10px;border:1px solid #1e293b;width:140px;text-align:center;">Quantity</th>
          </tr>
        </thead>
        <tbody>
          ${rowsHtml}
          <tr style="background:#f8fafc;">
            <td colspan="2" style="padding:9px 12px;border:1px solid #1e293b;text-align:center;font-weight:700;">Total</td>
            <td style="padding:9px 10px;border:1px solid #1e293b;text-align:center;font-weight:700;">${totalQty}</td>
          </tr>
        </tbody>
      </table>

      <p style="margin:14px 0;">${nl2br(closingLine)}</p>
      <p style="margin:14px 0 10px 0;">${nl2br(signOffLine)}</p>
      <div style="margin-top:8px;font-size:13px;line-height:1.5;">
        ${buildSignatureBlockHtml(tpl, sender.name)}
      </div>
    </div>
  `;

  const sigText = [
    tpl.signatureCompany,
    tpl.signatureName,
    tpl.signatureDepartment,
    tpl.signaturePhone,
  ].filter(Boolean);

  const text = [
    greetingLine,
    '',
    openingLine,
    ...(tpl.tableTitle ? ['', tpl.tableTitle] : []),
    '',
    ...items.map(
      (item, i) =>
        `${i + 1}. ${item.productName} - Qty: ${Number(item.rfqQty) || 1} ${item.uom || 'Pcs'}`
    ),
    `Total Qty: ${totalQty}`,
    '',
    closingLine,
    '',
    signOffLine,
    ...(sigText.length ? sigText : [sender.name]),
  ].join('\n');

  return {
    subject: tpl.subject,
    html,
    text,
  };
}

function buildFinalPoEmailTemplate({ vendorName, items, template }) {
  const sender = parseFromAddress();
  const tpl = sanitizeTemplate(template, 'final_po');

  const greetingLine = tpl.greeting || `Dear ${vendorName},`;
  const openingLine =
    tpl.openingComment ||
    'Based on your quotation, please confirm acceptance and dispatch schedule for the following purchase order items:';
  const closingLine =
    tpl.closingNote ||
    'Please reply to confirm which items are accepted for delivery.';
  const signOffLine = tpl.signOff || 'Best regards,';

  const grandTotal = items.reduce(
    (sum, item) =>
      sum + (Number(item.finalQty) || 0) * (Number(item.unitPrice) || 0),
    0
  );

  const tableTitleRow = tpl.tableTitle
    ? `
      <tr>
        <th colspan="5" style="padding:14px 12px;border:1px solid #1e293b;text-align:center;font-size:17px;font-weight:700;color:#0f172a;background:#ffffff;">
          ${escapeHtml(tpl.tableTitle)}
        </th>
      </tr>`
    : '';

  const rowsHtml = items
    .map((item, idx) => {
      const qty = Number(item.finalQty) || 0;
      const rate = Number(item.unitPrice) || 0;
      const total = qty * rate;
      return `
      <tr>
        <td style="padding:9px 10px;border:1px solid #1e293b;text-align:center;">${idx + 1}</td>
        <td style="padding:9px 12px;border:1px solid #1e293b;font-weight:600;text-align:left;">${escapeHtml(item.productName)}</td>
        <td style="padding:9px 10px;border:1px solid #1e293b;text-align:center;">${qty} ${escapeHtml(item.uom || 'Pcs')}</td>
        <td style="padding:9px 10px;border:1px solid #1e293b;text-align:right;">${formatInr(rate)}</td>
        <td style="padding:9px 10px;border:1px solid #1e293b;text-align:right;font-weight:600;">${formatInr(total)}</td>
      </tr>`;
    })
    .join('');

  const html = `
    <div style="font-family:Arial,Helvetica,sans-serif;max-width:740px;margin:0 auto;color:#0f172a;font-size:14px;line-height:1.55;">
      <p style="margin:0 0 12px 0;">${nl2br(greetingLine)}</p>
      <p style="margin:0 0 16px 0;">${nl2br(openingLine)}</p>

      <table style="width:100%;border-collapse:collapse;margin:16px 0 18px 0;font-size:14px;">
        <thead>
          ${tableTitleRow}
          <tr style="background:#f8fafc;">
            <th style="padding:9px 10px;border:1px solid #1e293b;width:65px;text-align:center;">Sr. No.</th>
            <th style="padding:9px 12px;border:1px solid #1e293b;text-align:left;">Item Name</th>
            <th style="padding:9px 10px;border:1px solid #1e293b;width:110px;text-align:center;">Final Qty</th>
            <th style="padding:9px 10px;border:1px solid #1e293b;width:120px;text-align:right;">Unit Price</th>
            <th style="padding:9px 10px;border:1px solid #1e293b;width:130px;text-align:right;">Total</th>
          </tr>
        </thead>
        <tbody>
          ${rowsHtml}
          <tr style="background:#f8fafc;">
            <td colspan="4" style="padding:10px 12px;border:1px solid #1e293b;text-align:right;font-weight:700;">Grand Total</td>
            <td style="padding:10px 10px;border:1px solid #1e293b;text-align:right;font-weight:800;color:#0f766e;">${formatInr(grandTotal)}</td>
          </tr>
        </tbody>
      </table>

      <p style="margin:14px 0;">${nl2br(closingLine)}</p>
      <p style="margin:14px 0 10px 0;">${nl2br(signOffLine)}</p>
      <div style="margin-top:8px;font-size:13px;line-height:1.5;">
        ${buildSignatureBlockHtml(tpl, sender.name)}
      </div>
    </div>
  `;

  const sigText = [
    tpl.signatureCompany,
    tpl.signatureName,
    tpl.signatureDepartment,
    tpl.signaturePhone,
  ].filter(Boolean);

  const text = [
    greetingLine,
    '',
    openingLine,
    ...(tpl.tableTitle ? ['', tpl.tableTitle] : []),
    '',
    ...items.map((item, i) => {
      const qty = Number(item.finalQty) || 0;
      const rate = Number(item.unitPrice) || 0;
      return `${i + 1}. ${item.productName} | Qty: ${qty} ${item.uom || 'Pcs'} | Unit Price: ${formatInr(rate)} | Total: ${formatInr(qty * rate)}`;
    }),
    `Grand Total: ${formatInr(grandTotal)}`,
    '',
    closingLine,
    '',
    signOffLine,
    ...(sigText.length ? sigText : [sender.name]),
  ].join('\n');

  return {
    subject: tpl.subject,
    html,
    text,
  };
}

exports.getRfqMailTemplate = async (req, res) => {
  try {
    const companyId = getCompanyKey(req);
    const template = await loadSavedTemplate(companyId, 'rfq');
    return res.json({ success: true, template });
  } catch (err) {
    console.error('[GET_RFQ_MAIL_TEMPLATE_ERROR]', err);
    return res.status(500).json({ success: false, message: err.message });
  }
};

exports.saveRfqMailTemplate = async (req, res) => {
  try {
    const companyId = getCompanyKey(req);
    const template = await persistTemplate(
      companyId,
      req.body?.template || req.body || {},
      'rfq'
    );
    return res.json({
      success: true,
      message: 'RFQ mail format saved successfully.',
      template,
    });
  } catch (err) {
    console.error('[SAVE_RFQ_MAIL_TEMPLATE_ERROR]', err);
    return res.status(500).json({ success: false, message: err.message });
  }
};

exports.getFinalOrderMailTemplate = async (req, res) => {
  try {
    const companyId = getCompanyKey(req);
    const template = await loadSavedTemplate(companyId, 'final_po');
    return res.json({ success: true, template });
  } catch (err) {
    console.error('[GET_FINAL_PO_MAIL_TEMPLATE_ERROR]', err);
    return res.status(500).json({ success: false, message: err.message });
  }
};

exports.saveFinalOrderMailTemplate = async (req, res) => {
  try {
    const companyId = getCompanyKey(req);
    const template = await persistTemplate(
      companyId,
      req.body?.template || req.body || {},
      'final_po'
    );
    return res.json({
      success: true,
      message: 'Final PO mail format saved successfully.',
      template,
    });
  } catch (err) {
    console.error('[SAVE_FINAL_PO_MAIL_TEMPLATE_ERROR]', err);
    return res.status(500).json({ success: false, message: err.message });
  }
};

exports.sendRfqEmail = async (req, res) => {
  try {
    const { items = [], vendors = [], template: bodyTemplate } = req.body || {};

    if (!Array.isArray(items) || items.length === 0) {
      return res
        .status(400)
        .json({ success: false, message: 'No RFQ items provided.' });
    }
    if (!Array.isArray(vendors) || vendors.length === 0) {
      return res
        .status(400)
        .json({ success: false, message: 'No vendors selected.' });
    }

    const companyId = getCompanyKey(req);
    const template = bodyTemplate
      ? sanitizeTemplate(bodyTemplate, 'rfq')
      : await loadSavedTemplate(companyId, 'rfq');

    const sentVendors = [];
    const failedVendors = [];
    const skippedVendors = [];

    for (const vendor of vendors) {
      const vendorName = (vendor.name || 'Vendor').trim();
      const vendorEmail = (vendor.email || '').trim();

      if (!vendorEmail) {
        skippedVendors.push(`${vendorName} (No email in Vendor Master)`);
        continue;
      }

      try {
        const mail = buildRfqEmailTemplate({ vendorName, items, template });
        const ccList = parseCcRecipients(template.ccEmails, vendorEmail);

        const result = await sendPurchaseMail({
          toEmail: vendorEmail,
          toName: vendorName,
          cc: ccList,
          attachments: template.attachments,
          ...mail,
        });
        sentVendors.push({
          id: vendor.id,
          name: vendorName,
          email: vendorEmail,
          ccCount: ccList.length,
          attachmentCount: template.attachments.length,
          provider: result.provider,
        });
      } catch (err) {
        failedVendors.push(`${vendorName}: ${err.message}`);
      }
    }

    const success = sentVendors.length > 0;
    return res.status(success ? 200 : 400).json({
      success,
      message: success
        ? `RFQ mail sent to ${sentVendors.length} vendor(s).`
        : skippedVendors.length > 0
        ? 'Selected vendor(s) do not have email addresses in Vendor Master.'
        : 'Failed to send RFQ emails.',
      sentVendors,
      failedVendors,
      skippedVendors,
    });
  } catch (err) {
    console.error('[RFQ_EMAIL_ERROR]', err);
    return res
      .status(500)
      .json({ success: false, message: err.message || 'Server error' });
  }
};

exports.sendFinalOrderEmail = async (req, res) => {
  try {
    const { items = [], template: bodyTemplate } = req.body || {};

    if (!Array.isArray(items) || items.length === 0) {
      return res
        .status(400)
        .json({ success: false, message: 'No final order items provided.' });
    }

    const companyId = getCompanyKey(req);
    const template = bodyTemplate
      ? sanitizeTemplate(bodyTemplate, 'final_po')
      : await loadSavedTemplate(companyId, 'final_po');

    const groupedByVendor = new Map();
    for (const item of items) {
      const key = item.vendorId || item.vendorName;
      if (!groupedByVendor.has(key)) {
        groupedByVendor.set(key, {
          vendorId: item.vendorId || '',
          vendorName: (item.vendorName || 'Vendor').trim(),
          vendorEmail: (item.vendorEmail || '').trim(),
          items: [],
        });
      }
      groupedByVendor.get(key).items.push(item);
    }

    const sentVendors = [];
    const failedVendors = [];
    const skippedVendors = [];

    for (const group of groupedByVendor.values()) {
      if (!group.vendorEmail) {
        skippedVendors.push(`${group.vendorName} (No email in Vendor Master)`);
        continue;
      }

      try {
        const mail = buildFinalPoEmailTemplate({
          vendorName: group.vendorName,
          items: group.items,
          template,
        });
        const ccList = parseCcRecipients(template.ccEmails, group.vendorEmail);

        const result = await sendPurchaseMail({
          toEmail: group.vendorEmail,
          toName: group.vendorName,
          cc: ccList,
          attachments: template.attachments,
          ...mail,
        });
        sentVendors.push({
          id: group.vendorId,
          name: group.vendorName,
          email: group.vendorEmail,
          itemCount: group.items.length,
          ccCount: ccList.length,
          attachmentCount: template.attachments.length,
          provider: result.provider,
        });
      } catch (err) {
        failedVendors.push(`${group.vendorName}: ${err.message}`);
      }
    }

    const success = sentVendors.length > 0;
    return res.status(success ? 200 : 400).json({
      success,
      message: success
        ? `Purchase Order mail sent to ${sentVendors.length} vendor(s).`
        : skippedVendors.length > 0
        ? 'Selected vendor(s) do not have email addresses in Vendor Master.'
        : 'Failed to send Purchase Order emails.',
      sentVendors,
      failedVendors,
      skippedVendors,
    });
  } catch (err) {
    console.error('[FINAL_PO_EMAIL_ERROR]', err);
    return res
      .status(500)
      .json({ success: false, message: err.message || 'Server error' });
  }
};