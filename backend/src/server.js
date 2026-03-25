require('dotenv').config();
const express = require('express');
const cors = require('cors');
const bodyParser = require('body-parser');
const cron = require('node-cron');
const path = require('path');

const pool = require('./config/database');
const ingestion = require('./modules/ingestion');
const aiEngine = require('./modules/aiEngine');

const app = express();

// Middleware
app.use(cors());
app.use(bodyParser.json({ limit: '50mb' }));
app.use(bodyParser.urlencoded({ limit: '50mb', extended: true }));

// Serve frontend
app.use(express.static(path.join(__dirname, '../../frontend')));

// Avoid noisy 404 for favicon in browser console
app.get('/favicon.ico', (req, res) => res.status(204).end());

// API Routes
app.use('/api/market', require('./routes/market'));
app.use('/api/analysis', require('./routes/analysis'));
app.use('/api/backtest', require('./routes/backtest'));

/**
 * Health Check
 */
app.get('/api/health', async (req, res) => {
  try {
    const connection = await pool.getConnection();
    await connection.ping();
    connection.release();

    res.json({
      status: 'ok',
      timestamp: new Date().toISOString(),
      database: 'connected',
    });
  } catch (error) {
    res.status(503).json({
      status: 'error',
      error: error.message,
      database: 'disconnected',
    });
  }
});

/**
 * Serve index.html for root path
 */
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, '../../frontend/index.html'));
});

/**
 * CRON JOBS - Automated Tasks
 */

// Daily data ingestion at market close (4 PM EST / 16:00)
// Schedule: 0 16 * * * (4 PM daily)
const ingestionSchedule = process.env.CRON_INGESTION_SCHEDULE || '0 16 * * *';

cron.schedule(ingestionSchedule, async () => {
  console.log(`\n[CRON] Starting daily ingestion job at ${new Date().toISOString()}`);
  try {
    const symbols = ['AAPL', 'TSLA', 'MSFT', 'GOOGL'];
    const results = await ingestion.ingestData(symbols);

    console.log(`[CRON] Ingestion results:`, results);

    // After ingestion, calculate indicators
    const connection = await pool.getConnection();
    const [assets] = await connection.execute('SELECT asset_id FROM assets WHERE symbol IN (?)', [
      symbols,
    ]);
    connection.release();

    const calculator = require('./modules/calculator');
    for (const asset of assets) {
      await calculator.calculateAndStoreIndicators(asset.asset_id);
    }

    console.log(`[CRON] Indicators calculated for all assets`);
  } catch (error) {
    console.error('[CRON] Ingestion job failed:', error.message);
  }
});

// Daily AI analysis at 5 PM EST (after market data ingestion)
// Schedule: 0 17 * * * (5 PM daily)
cron.schedule('0 17 * * *', async () => {
  console.log(`\n[CRON] Starting daily AI analysis job at ${new Date().toISOString()}`);
  try {
    const symbols = ['AAPL', 'TSLA', 'MSFT', 'GOOGL'];
    const connection = await pool.getConnection();

    for (const symbol of symbols) {
      try {
        const [assets] = await connection.execute(
          'SELECT asset_id FROM assets WHERE symbol = ?',
          [symbol]
        );

        if (assets.length) {
          await aiEngine.analyzeSymbol(assets[0].asset_id, symbol);
        }
      } catch (error) {
        console.error(`[CRON] Analysis failed for ${symbol}:`, error.message);
      }
    }

    connection.release();
  } catch (error) {
    console.error('[CRON] Analysis job failed:', error.message);
  }
});

/**
 * Error Handling Middleware
 */
app.use((err, req, res, next) => {
  console.error('Unhandled error:', err);
  res.status(500).json({
    error: 'Internal server error',
    message: err.message,
  });
});

/**
 * Start Server
 */
const PORT = process.env.SERVER_PORT || 5000;

app.listen(PORT, () => {
  console.log(`
╔══════════════════════════════════════════════════════════════╗
║         AI Financial Analyzer Server Started                 ║
╚══════════════════════════════════════════════════════════════╝

✓ Server running on http://localhost:${PORT}
✓ Frontend available at http://localhost:${PORT}
✓ API docs at http://localhost:${PORT}/api/health

Cron Jobs Scheduled:
  • Data Ingestion: Daily at 4 PM EST
  • AI Analysis: Daily at 5 PM EST

Database: ${process.env.DB_HOST}:${process.env.DB_PORT}

Environment: ${process.env.NODE_ENV || 'development'}

Press Ctrl+C to stop the server
  `);
});

// Graceful shutdown
process.on('SIGINT', () => {
  console.log('\n[Server] Shutting down gracefully...');
  pool.end(() => {
    console.log('[Server] Database connections closed');
    process.exit(0);
  });
});

module.exports = app;
