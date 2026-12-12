/**
 * Extracts tenant company_id from teammate's auth middleware (req.user)
 * or fallback header (x-company-id) for standalone mode.
 */
function attachCompanyContext(req, res, next) {
  const raw = req.user?.company_id ?? req.headers['x-company-id'] ?? 1;
  const parsed = Number(raw);
  req.companyId = Number.isFinite(parsed) && parsed > 0 ? parsed : 1;
  next();
}

module.exports = { attachCompanyContext };