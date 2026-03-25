const express = require('express');
const aiEngine = require('../modules/aiEngine');
const calculator = require('../modules/calculator');
const pool = require('../config/database');

const router = express.Router();

/**
 * GET /api/analysis/:symbol
 * Get latest AI analysis for a symbol
 */
router.get('/:symbol', async (req, res) => {
  try {
    const symbol = req.params.symbol.toUpperCase();
    const connection = await pool.getConnection();

    const query = `
      SELECT 
        ai.inference_id, ai.prediction_date, ai.final_decision, ai.confidence_score,
        ai.llm_thinking, ai.key_factors, a.asset_id
      FROM ai_inferences ai
      JOIN assets a ON ai.asset_id = a.asset_id
      WHERE a.symbol = ?
      ORDER BY ai.prediction_date DESC
      LIMIT 1
    `;

    const [data] = await connection.execute(query, [symbol]);
    connection.release();

    if (data.length === 0) {
      return res.status(404).json({ error: 'No analysis found for this symbol' });
    }

    res.json({
      success: true,
      analysis: data[0],
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

/**
 * GET /api/analysis/:symbol/history
 * Get past analyses
 */
router.get('/:symbol/history', async (req, res) => {
  try {
    const symbol = req.params.symbol.toUpperCase();
    const limit = Math.min(parseInt(req.query.limit) || 10, 100); // Cap at 100

    const connection = await pool.getConnection();

    const query = `
      SELECT 
        ai.inference_id, ai.prediction_date, ai.final_decision, 
        ai.confidence_score, ai.key_factors, a.symbol
      FROM ai_inferences ai
      JOIN assets a ON ai.asset_id = a.asset_id
      WHERE a.symbol = ?
      ORDER BY ai.prediction_date DESC
    `;

    const [data] = await connection.execute(query, [symbol]);
    connection.release();

    // Return last N items
    const result = data.slice(0, limit).reverse();

    res.json({
      success: true,
      count: result.length,
      history: result,
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

/**
 * POST /api/analysis/:symbol/generate
 * Force new analysis for a symbol
 */
router.post('/:symbol/generate', async (req, res) => {
  try {
    const symbol = req.params.symbol.toUpperCase();
    const connection = await pool.getConnection();

    const [assets] = await connection.execute('SELECT asset_id FROM assets WHERE symbol = ?', [
      symbol,
    ]);
    connection.release();

    if (!assets.length) {
      return res.status(404).json({ error: 'Symbol not found' });
    }

    const assetId = assets[0].asset_id;

    // Run analysis
    const result = await aiEngine.analyzeSymbol(assetId, symbol);

    if (!result.success) {
      return res.status(500).json({ error: result.error });
    }

    res.json({
      success: true,
      analysis: result.inference,
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

module.exports = router;
