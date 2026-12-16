const express = require('express');
const cors = require('cors');
const db = require('./config/db');
const { attachCompanyContext } = require('./middlewares/company.middleware');
const { errorHandler } = require('./middlewares/error.middleware');

const inventoryRoutes = require('./modules/04_inventory/inventory.routes');
const purchaseRoutes = require('./modules/05_purchase/purchase.routes');
const {
  createManufacturingRouter,
  initManufacturingTables,
} = require('./modules/08_manufacturing/manufacturing.routes');

const app = express();

app.use(cors());
app.use(express.json({ limit: '25mb' }));
app.use(attachCompanyContext);

// Auto-initialize Manufacturing tables on boot
initManufacturingTables(db).catch((err) =>
  console.error('❌ Manufacturing table init failed:', err.message)
);

// Module Routes
app.use('/api/inventory', inventoryRoutes);
app.use('/api/purchase', purchaseRoutes);
app.use('/api/manufacturing', createManufacturingRouter(db));

// Health Checks
app.get('/', (req, res) => {
  res.json({
    status: 'UP',
    message: 'Inventory, Purchase & Manufacturing ERP Backend is live!',
  });
});

app.get('/api/health', (req, res) => {
  res.json({
    status: 'UP',
    message: 'Inventory, Purchase & Manufacturing ERP Backend is running smoothly!',
  });
});

// Centralized Error Middleware (must be last)
app.use(errorHandler);

module.exports = app;
