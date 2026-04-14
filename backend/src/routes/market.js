const express = require('express');
const pool = require('../config/database');
const ingestion = require('../modules/ingestion');
const calculator = require('../modules/calculator');

const router = express.Router();

/**
 * POST /api/market/refresh
 * Fetch real data from Yahoo Finance and update database
 */
router.post('/refresh', async (req, res) => {
  try {
    const symbols = req.body.symbols || ['AAPL', 'TSLA', 'MSFT', 'GOOGL'];
    
    console.log(`[API] Refreshing data for: ${symbols.join(', ')}`);
    
    // Fetch fresh data
    const results = await ingestion.ingestData(symbols);
    
    // Calculate indicators
    const connection = await pool.getConnection();
    for (const symbol of symbols) {
      try {
        const [assets] = await connection.execute(
          'SELECT asset_id FROM assets WHERE symbol = ?',
          [symbol]
        );
        if (assets.length > 0) {
          await calculator.calculateAndStoreIndicators(assets[0].asset_id);
        }
      } catch (error) {
        console.error(`Error processing ${symbol}:`, error.message);
      }
    }
    connection.release();

    const success = results.failed.length === 0;

    res.json({
      success,
      message: success
        ? `Updated ${results.success.length} symbols with real data`
        : `Updated ${results.success.length}/${symbols.length} symbols; failed: ${results.failed.join(', ')}`,
      symbols: symbols,
      results,
    });
  } catch (error) {
    res.status(500).json({ 
      success: false,
      error: error.message 
    });
  }
});

/**
 * POST /api/market/ingest
 * Manually trigger data ingestion
 */
router.post('/ingest', async (req, res) => {
  try {
    const symbols = req.body.symbols || ['AAPL', 'TSLA'];

    const results = await ingestion.ingestData(symbols);

    res.json({
      success: true,
      results: results,
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

/**
 * GET /api/market/:symbol
 * Get latest market data for a symbol
 */
router.get('/:symbol', async (req, res) => {
  try {
    const symbol = req.params.symbol.toUpperCase();
    const connection = await pool.getConnection();

    const query = `
      SELECT 
        a.asset_id, a.symbol, a.name,
        d.data_date, d.open_price, d.high_price, d.low_price, d.close_price, 
        d.volume, d.sma_50, d.sma_200, d.rsi_14, d.macd
      FROM daily_market_data d
      JOIN assets a ON d.asset_id = a.asset_id
      WHERE a.symbol = ?
      ORDER BY d.data_date DESC
      LIMIT 1
    `;

    const [data] = await connection.execute(query, [symbol]);
    connection.release();

    if (data.length === 0) {
      return res.status(404).json({ error: 'Symbol not found' });
    }

    res.json({
      success: true,
      data: data[0],
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

/**
 * GET /api/market/:symbol/history
 * Get historical market data
 */
router.get('/:symbol/history', async (req, res) => {
  try {
    const symbol = req.params.symbol.toUpperCase();
    const days = Math.min(parseInt(req.query.days) || 100, 1000); // Cap at 1000 days

    const connection = await pool.getConnection();

    const query = `
      SELECT 
        d.data_date, d.open_price, d.high_price, d.low_price, d.close_price, 
        d.volume, d.sma_50, d.sma_200, d.rsi_14, d.macd
      FROM daily_market_data d
      JOIN assets a ON d.asset_id = a.asset_id
      WHERE a.symbol = ?
      ORDER BY d.data_date ASC
    `;

    const [data] = await connection.execute(query, [symbol]);
    connection.release();

    if (data.length === 0) {
      return res.status(404).json({ error: 'No data found for symbol' });
    }

    // Return last N days and normalize OHLC for chart stability.
    // Some historical imports may contain adjusted close while open/high/low are raw,
    // which can make close fall outside [low, high] and break candlestick rendering.
    const result = data.slice(-days).map((row) => {
      let open = Number(row.open_price);
      let high = Number(row.high_price);
      let low = Number(row.low_price);
      const close = Number(row.close_price);

      if (![open, high, low, close].every(Number.isFinite)) {
        return row;
      }

      // If close is far outside OHLC range, rescale O/H/L around close for chart safety.
      // This protects the UI from mixed adjusted-vs-raw historical imports.
      const outOfRange = close > high || close < low;
      if (outOfRange) {
        const baseline = Math.max((open + high + low) / 3, 1e-6);
        const ratio = close / baseline;
        open *= ratio;
        high *= ratio;
        low *= ratio;
      }

      const normalizedHigh = Math.max(high, open, close);
      const normalizedLow = Math.min(low, open, close);

      return {
        ...row,
        open_price: open,
        high_price: normalizedHigh,
        low_price: normalizedLow,
      };
    });

    res.json({
      success: true,
      count: result.length,
      data: result,
    });
  } catch (error) {
    console.error('Error fetching history:', error);
    res.status(500).json({ error: error.message });
  }
});

module.exports = router;
