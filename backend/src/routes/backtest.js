const express = require('express');
const aiEngine = require('../modules/aiEngine');
const pool = require('../config/database');

const router = express.Router();

/**
 * GET /api/backtest/:symbol
 * Get backtest data comparing past predictions vs actual performance
 */
router.get('/:symbol', async (req, res) => {
  try {
    const symbol = req.params.symbol.toUpperCase();
    const connection = await pool.getConnection();

    const query = `
      SELECT 
        ai.inference_id, ai.prediction_date, ai.final_decision, 
        ai.confidence_score, d.close_price, a.asset_id
      FROM ai_inferences ai
      JOIN assets a ON ai.asset_id = a.asset_id
      JOIN daily_market_data d ON a.asset_id = d.asset_id AND ai.prediction_date = d.data_date
      WHERE a.symbol = ?
      ORDER BY ai.prediction_date DESC
      LIMIT 50
    `;

    const [data] = await connection.execute(query, [symbol]);
    connection.release();

    // Calculate accuracy for each prediction
    const accuracyData = await Promise.all(
      data.map(async (d) => {
        const accuracy = await aiEngine.calculateAccuracy(d.inference_id);
        return { ...d, accuracy };
      })
    );

    res.json({
      success: true,
      symbol: symbol,
      backtest_data: accuracyData,
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

/**
 * GET /api/backtest/comparison
 * Compare predictions across date range
 */
router.get('/comparison', async (req, res) => {
  try {
    const fromDate = req.query.from || '2024-01-01';
    const toDate = req.query.to || new Date().toISOString().split('T')[0];

    const connection = await pool.getConnection();

    const query = `
      SELECT 
        a.symbol, ai.final_decision, COUNT(*) as count,
        AVG(ai.confidence_score) as avg_confidence
      FROM ai_inferences ai
      JOIN assets a ON ai.asset_id = a.asset_id
      WHERE ai.prediction_date BETWEEN ? AND ?
      GROUP BY a.symbol, ai.final_decision
      ORDER BY a.symbol, ai.prediction_date DESC
    `;

    const [data] = await connection.execute(query, [fromDate, toDate]);
    connection.release();

    // Group by symbol
    const grouped = {};
    data.forEach((row) => {
      if (!grouped[row.symbol]) grouped[row.symbol] = [];
      grouped[row.symbol].push(row);
    });

    res.json({
      success: true,
      period: { from: fromDate, to: toDate },
      comparison: grouped,
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

/**
 * GET /api/backtest/performance
 * Calculate win rate and performance metrics
 */
router.get('/performance', async (req, res) => {
  try {
    const symbol = req.query.symbol || 'AAPL';
    const connection = await pool.getConnection();

    const query = `
      SELECT 
        ai.final_decision,
        COUNT(*) as total_predictions,
        SUM(CASE WHEN ai.actual_price_next_5d > 0 THEN 1 ELSE 0 END) as positive_5d,
        SUM(CASE WHEN ai.actual_price_next_10d > 0 THEN 1 ELSE 0 END) as positive_10d,
        AVG(ai.confidence_score) as avg_confidence
      FROM ai_inferences ai
      JOIN assets a ON ai.asset_id = a.asset_id
      WHERE a.symbol = ?
      GROUP BY ai.final_decision
    `;

    const [data] = await connection.execute(query, [symbol]);
    connection.release();

    res.json({
      success: true,
      symbol: symbol,
      performance: data,
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

module.exports = router;
