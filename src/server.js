const express = require('express');
const cors = require('cors');
const dotenv = require('dotenv');
const path = require('path');

dotenv.config({ path: path.resolve(__dirname, '../.env') });
dotenv.config();

// Trigger DB connection & auto-migration on boot
require('./config/db');

const app = express();
const PORT = process.env.PORT || 5000;

app.use(cors());
app.use(express.json({ limit: '25mb' }));

// Modules (Teammate-compatible mount paths)
const inventoryRoutes = require('./modules/04_inventory/inventory.routes');
app.use('/api/inventory', inventoryRoutes);

const purchaseRoutes = require('./modules/05_purchase/purchase.routes');
app.use('/api/purchase', purchaseRoutes);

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

app.listen(PORT, '0.0.0.0', () => {
  console.log(`🚀 ERP Backend Server running on port ${PORT}`);
});