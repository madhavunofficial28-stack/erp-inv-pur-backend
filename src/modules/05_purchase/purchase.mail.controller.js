const nodemailer = require('nodemailer');

const escapeHtml = (str = '') =>
  String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

const formatInr = (num) => {
  const val = Number(num) || 0;
  return `₹${val.toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
};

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

async function sendViaBrevoApi({ toEmail, toName, subject, html, text }) {
  const apiKey = (process.env.BREVO_API_KEY || '').trim();
  if (!apiKey) throw new Error('BREVO_API_KEY missing in .env');

  const sender = parseFromAddress();
  if (!sender.email) {
    throw new Error('SMTP_FROM (verified sender email) missing in .env');
  }

  const response = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: {
      accept: 'application/json',
      'content-type': 'application/json',
      'api-key': apiKey,
    },
    body: JSON.stringify({
      sender: { name: sender.name, email: sender.email },
      to: [{ email: toEmail, name: toName || toEmail }],
      subject,
      htmlContent: html,
      textContent: text,
    }),
  });

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data.message || `Brevo API failed (${response.status})`);
  }

  return { provider: 'brevo_api', messageId: data.messageId || '' };
}

async function sendViaNodemailer({ toEmail, toName, subject, html, text }) {
  const transporter = getNodemailerTransporter();
  if (!transporter) {
    throw new Error('SMTP_HOST / SMTP_USER / SMTP_PASS missing in .env');
  }

  const sender = parseFromAddress();
  const fromHeader = (process.env.SMTP_FROM || '').trim() ||
    `"${sender.name}" <${sender.email}>`;

  const info = await transporter.sendMail({
    from: fromHeader,
    to: toName ? `"${toName}" <${toEmail}>` : toEmail,
    subject,
    text,
    html,
  });

  return { provider: 'smtp', messageId: info.messageId || '' };
}

async function sendPurchaseMail({ toEmail, toName, subject, html, text }) {
  const errors = [];

  // 1. Pehle Brevo HTTPS API try karega (Railway par best chalta hai)
  if ((process.env.BREVO_API_KEY || '').trim()) {
    try {
      return await sendViaBrevoApi({ toEmail, toName, subject, html, text });
    } catch (err) {
      console.error('[MAIL] Brevo API failed:', err.message);
      errors.push(`Brevo API: ${err.message}`);
    }
  }

  // 2. Fallback: Nodemailer SMTP (agar SMTP credentials set hain)
  const smtp = getSmtpConfig();
  if (smtp.host && smtp.user && smtp.pass) {
    try {
      return await sendViaNodemailer({ toEmail, toName, subject, html, text });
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

function buildRfqEmailTemplate({ vendorName, items }) {
  const sender = parseFromAddress();
  const rowsHtml = items
    .map(
      (item, idx) => `
      <tr>
        <td style="padding:10px;border:1px solid #e2e8f0;text-align:center;">${idx + 1}</td>
        <td style="padding:10px;border:1px solid #e2e8f0;font-weight:600;">${escapeHtml(item.productName)}</td>
        <td style="padding:10px;border:1px solid #e2e8f0;">${escapeHtml(item.skuCode || '-')}</td>
        <td style="padding:10px;border:1px solid #e2e8f0;text-align:center;">${Number(item.rfqQty) || 1} ${escapeHtml(item.uom || 'Pcs')}</td>
      </tr>`
    )
    .join('');

  const html = `
    <div style="font-family:Arial,sans-serif;max-width:680px;margin:0 auto;color:#1e293b;">
      <h2 style="color:#0f766e;margin-bottom:6px;">Request for Quotation (RFQ)</h2>
      <p>Dear <strong>${escapeHtml(vendorName)}</strong>,</p>
      <p>Please share your best price quotation, GST details, and expected delivery timeline for the following item(s):</p>
      <table style="width:100%;border-collapse:collapse;margin:16px 0;font-size:14px;">
        <thead>
          <tr style="background:#f1f5f9;">
            <th style="padding:10px;border:1px solid #e2e8f0;width:45px;">#</th>
            <th style="padding:10px;border:1px solid #e2e8f0;text-align:left;">Item Name</th>
            <th style="padding:10px;border:1px solid #e2e8f0;text-align:left;">SKU</th>
            <th style="padding:10px;border:1px solid #e2e8f0;text-align:center;">Inquiry Qty</th>
          </tr>
        </thead>
        <tbody>${rowsHtml}</tbody>
      </table>
      <p style="margin-top:16px;">Kindly reply to this email with your quotation at the earliest.</p>
      <p style="color:#64748b;font-size:12px;">Regards,<br/>${escapeHtml(sender.name)}</p>
    </div>
  `;

  const text = [
    `Dear ${vendorName},`,
    '',
    'Please provide pricing for the listed items:',
    ...items.map(
      (item, i) =>
        `${i + 1}. ${item.productName} (${item.skuCode || '-'}) - Qty: ${item.rfqQty || 1} ${item.uom || 'Pcs'}`
    ),
    '',
    'Regards,',
    sender.name,
  ].join('\n');

  return {
    subject: 'Request for Quote - Please provide pricing for listed items',
    html,
    text,
  };
}

function buildFinalPoEmailTemplate({ vendorName, items }) {
  const sender = parseFromAddress();
  const grandTotal = items.reduce(
    (sum, item) => sum + (Number(item.finalQty) || 0) * (Number(item.unitPrice) || 0),
    0
  );

  const rowsHtml = items
    .map((item, idx) => {
      const qty = Number(item.finalQty) || 0;
      const rate = Number(item.unitPrice) || 0;
      const total = qty * rate;
      return `
      <tr>
        <td style="padding:10px;border:1px solid #e2e8f0;text-align:center;">${idx + 1}</td>
        <td style="padding:10px;border:1px solid #e2e8f0;font-weight:600;">${escapeHtml(item.productName)}</td>
        <td style="padding:10px;border:1px solid #e2e8f0;text-align:center;">${qty} ${escapeHtml(item.uom || 'Pcs')}</td>
        <td style="padding:10px;border:1px solid #e2e8f0;text-align:right;">${formatInr(rate)}</td>
        <td style="padding:10px;border:1px solid #e2e8f0;text-align:right;font-weight:600;">${formatInr(total)}</td>
      </tr>`;
    })
    .join('');

  const html = `
    <div style="font-family:Arial,sans-serif;max-width:720px;margin:0 auto;color:#1e293b;">
      <h2 style="color:#0f766e;margin-bottom:6px;">Final Purchase Order</h2>
      <p>Dear <strong>${escapeHtml(vendorName)}</strong>,</p>
      <p>Based on your quotation, please confirm acceptance and dispatch schedule for the following purchase order items:</p>
      <table style="width:100%;border-collapse:collapse;margin:16px 0;font-size:14px;">
        <thead>
          <tr style="background:#f1f5f9;">
            <th style="padding:10px;border:1px solid #e2e8f0;width:45px;">#</th>
            <th style="padding:10px;border:1px solid #e2e8f0;text-align:left;">Item Name</th>
            <th style="padding:10px;border:1px solid #e2e8f0;text-align:center;">Final Qty</th>
            <th style="padding:10px;border:1px solid #e2e8f0;text-align:right;">Unit Price</th>
            <th style="padding:10px;border:1px solid #e2e8f0;text-align:right;">Total</th>
          </tr>
        </thead>
        <tbody>
          ${rowsHtml}
          <tr style="background:#f8fafc;">
            <td colspan="4" style="padding:11px;border:1px solid #e2e8f0;text-align:right;font-weight:700;">Grand Total</td>
            <td style="padding:11px;border:1px solid #e2e8f0;text-align:right;font-weight:800;color:#0f766e;">${formatInr(grandTotal)}</td>
          </tr>
        </tbody>
      </table>
      <p style="margin-top:16px;">Please reply to confirm which items are accepted for delivery.</p>
      <p style="color:#64748b;font-size:12px;">Regards,<br/>${escapeHtml(sender.name)}</p>
    </div>
  `;

  const text = [
    `Dear ${vendorName},`,
    '',
    'Final Purchase Order Details:',
    ...items.map((item, i) => {
      const qty = Number(item.finalQty) || 0;
      const rate = Number(item.unitPrice) || 0;
      return `${i + 1}. ${item.productName} | Qty: ${qty} ${item.uom || 'Pcs'} | Unit Price: ${formatInr(rate)} | Total: ${formatInr(qty * rate)}`;
    }),
    `Grand Total: ${formatInr(grandTotal)}`,
    '',
    'Please reply to confirm accepted items for delivery.',
  ].join('\n');

  return {
    subject: 'Final Purchase Order - Please confirm items & delivery schedule',
    html,
    text,
  };
}

exports.sendRfqEmail = async (req, res) => {
  try {
    const { items = [], vendors = [] } = req.body || {};

    if (!Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ success: false, message: 'No RFQ items provided.' });
    }
    if (!Array.isArray(vendors) || vendors.length === 0) {
      return res.status(400).json({ success: false, message: 'No vendors selected.' });
    }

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
        const mail = buildRfqEmailTemplate({ vendorName, items });
        const result = await sendPurchaseMail({
          toEmail: vendorEmail,
          toName: vendorName,
          ...mail,
        });
        sentVendors.push({
          id: vendor.id,
          name: vendorName,
          email: vendorEmail,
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
    return res.status(500).json({ success: false, message: err.message || 'Server error' });
  }
};

exports.sendFinalOrderEmail = async (req, res) => {
  try {
    const { items = [] } = req.body || {};

    if (!Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ success: false, message: 'No final order items provided.' });
    }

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
        });
        const result = await sendPurchaseMail({
          toEmail: group.vendorEmail,
          toName: group.vendorName,
          ...mail,
        });
        sentVendors.push({
          id: group.vendorId,
          name: group.vendorName,
          email: group.vendorEmail,
          itemCount: group.items.length,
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
    return res.status(500).json({ success: false, message: err.message || 'Server error' });
  }
};