const mysql = require('mysql2/promise');
const dotenv = require('dotenv');
const path = require('path');
const initInvPurSchema = require('./init_inv_pur_schema');

dotenv.config({ path: path.resolve(__dirname, '../../.env') });
dotenv.config();

const dbUrl = process.env.DATABASE_URL || process.env.MYSQL_URL;

let pool;
if (dbUrl) {
  const cleanUri = dbUrl.split('?')[0];
  pool = mysql.createPool({
    uri: cleanUri,
    ssl: process.env.DB_SSL === 'false' ? undefined : { rejectUnauthorized: false },
    allowPublicKeyRetrieval: true,
    enableKeepAlive: true,
    keepAliveInitialDelay: 0,
    waitForConnections: true,
    connectionLimit: 10,
    queueLimit: 0,
  });
} else {
  pool = mysql.createPool({
    host: process.env.DB_HOST || 'localhost',
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || 'root',
    database: process.env.DB_NAME || 'manufacturing_erp',
    port: parseInt(process.env.DB_PORT || '3306', 10),
    allowPublicKeyRetrieval: true,
    enableKeepAlive: true,
    keepAliveInitialDelay: 0,
    ssl:
      process.env.DB_SSL === 'true' ||
      process.env.DB_SSL === 'REQUIRED' ||
      process.env.DB_SSL === 'required'
        ? { rejectUnauthorized: false }
        : undefined,
    waitForConnections: true,
    connectionLimit: 10,
    queueLimit: 0,
  });
}

async function testConnection(retries = 5) {
  try {
    if (!dbUrl) {
      const dbName = process.env.DB_NAME || 'manufacturing_erp';
      const bootstrapConn = await mysql.createConnection({
        host: process.env.DB_HOST || 'localhost',
        user: process.env.DB_USER || 'root',
        password: process.env.DB_PASSWORD || 'root',
        port: parseInt(process.env.DB_PORT || '3306', 10),
        allowPublicKeyRetrieval: true,
      });
      await bootstrapConn.query(
        `CREATE DATABASE IF NOT EXISTS \`${dbName}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`
      );
      await bootstrapConn.end();
    }

    const connection = await pool.getConnection();
    console.log('✅ Connected to MySQL Database!');
    await initInvPurSchema(connection);
    connection.release();
  } catch (error) {
    console.error('❌ MySQL Connection Failed:', error.message);
    if (retries > 0) {
      console.log(`⏳ Retrying MySQL connection in 3s... (${retries} left)`);
      setTimeout(() => testConnection(retries - 1), 3000);
    } else {
      console.log('💡 Check MySQL service & Railway/local DB variables.');
    }
  }
}

testConnection();

module.exports = pool;