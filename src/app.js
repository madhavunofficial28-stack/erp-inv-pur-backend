const express = require('express');
const cors = require('cors');
const { attachCompanyContext } = require('./middlewares/company.middleware');
const { errorHandler } = require('./middlewares/error.middleware');

const inventoryRoutes = require('./modules/04_inventory/inventory.routes');
const purchaseRoutes = require('./modules/05_purchase/purchase.routes');

const app = express();

app.use(cors());
app.use(express.json({ limit: '25mb' }));
app.use(attachCompanyContext);

// Module Routes
app.use('/api/inventory', inventoryRoutes);
app.use('/api/purchase', purchaseRoutes);

// Health Checks
app.get('/', (req, res) => {
  res.json({
    status: 'UP',
    message: 'Inventory & Purchase ERP Backend is live!',
  });
});

app.get('/api/health', (req, res) => {
  res.json({
    status: 'UP',
    message: 'Inventory & Purchase ERP Backend is running smoothly!',
  });
});

// Centralized Error Middleware (must be last)
app.use(errorHandler);

module.exports = app;