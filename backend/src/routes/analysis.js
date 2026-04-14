const express = require('express');
const aiEngine = require('../modules/aiEngine');
const calculator = require('../modules/calculator');
const pool = require('../config/database');

const router = express.Router();

function normalizeTextForMatch(value = '') {
  return String(value)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[đĐ]/g, 'd')
    .toLowerCase();
}

function normalizeDisplayDecision(decision = '') {
  const normalized = String(decision || '').trim();
  if (!normalized) return 'Hold';
  if (/^strong\s*buy$/i.test(normalized)) return 'Strong Buy';
  if (/^strong\s*sell$/i.test(normalized)) return 'Strong Sell';
  if (/^buy$/i.test(normalized)) return 'Buy';
  if (/^sell$/i.test(normalized)) return 'Sell';
  if (/^hold$/i.test(normalized)) return 'Hold';
  return 'Hold';
}

function normalizeDecision(rawDecision = '') {
  const normalized = normalizeTextForMatch(rawDecision).trim();
  if (!normalized) return 'Hold';

  if (normalized.includes('strong sell') || normalized.includes('ban manh')) return 'Strong Sell';
  if (normalized.includes('strong buy') || normalized.includes('mua manh')) return 'Strong Buy';
  if (
    normalized.includes('sell') ||
    normalized.includes('ban') ||
    normalized.includes('close') ||
    normalized.includes('dong cua')
  ) {
    return 'Sell';
  }
  if (normalized.includes('buy') || normalized.includes('mua')) return 'Buy';
  if (normalized.includes('hold') || normalized.includes('giu') || normalized.includes('quan sat')) {
    return 'Hold';
  }

  return 'Hold';
}

function inferDecisionAndConfidence(text = '') {
  const raw = String(text || '');

  const decisionMatch = raw.match(
    /(?:FINAL\s*DECISION|RECOMMENDATION|KHUY\s*NGHI|KHUYEN\s*NGHI|QUYET\s*DINH(?:\s*CUOI\s*CUNG)?)\s*[:\-]?\s*([^\n\r<]+)/i
  );

  const decision = decisionMatch
    ? normalizeDecision(decisionMatch[1])
    : normalizeDecision(raw);

  const displayDecision = normalizeDisplayDecision(decision);

  const confidenceMatch = raw.match(
    /(?:CONFIDENCE|DO\s*TIN\s*CAY|DO\s*TIN\s*CO\s*SUAT)\s*[:\-]?\s*(\d{1,3}(?:\.\d+)?)\s*%?/i
  );

  let confidence = null;
  if (confidenceMatch) {
    const num = parseFloat(confidenceMatch[1]);
    if (Number.isFinite(num)) {
      confidence = Math.round(num <= 1 ? num * 100 : num);
      confidence = Math.max(0, Math.min(100, confidence));
    }
  }

  return { decision, confidence, displayDecision };
}

function extractStructuredSections(text = '') {
  const raw = String(text || '');
  const extract = (tag) => {
    const re = new RegExp(
      `<\\s*${tag}\\s*>([\\s\\S]*?)(?:<\\s*\\/\\s*${tag}\\s*>|<[A-Za-z]|FINAL\\s*DECISION|$)`,
      'i'
    );
    const m = raw.match(re);
    return m ? m[1].trim() : '';
  };

  return {
    technical_analysis: extract('TechnicalAnalysis'),
    fundamentals: extract('Fundamentals'),
    news_sentiment: extract('NewsSentiment'),
    conclusion: extract('Conclusion'),
  };
}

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
        ai.llm_model,
        COALESCE(NULLIF(ai.llm_thinking, ''), ai.llm_decision) AS llm_thinking,
        ai.llm_decision,
        ai.key_factors, a.asset_id
      FROM ai_inferences ai
      JOIN assets a ON ai.asset_id = a.asset_id
      WHERE a.symbol = ?
      ORDER BY ai.prediction_date DESC, ai.inference_id DESC
      LIMIT 1
    `;

    const [data] = await connection.execute(query, [symbol]);
    connection.release();

    if (data.length === 0) {
      return res.json({
        success: true,
        has_analysis: false,
        analysis: null,
        message: 'No analysis found for this symbol',
      });
    }

    const analysis = data[0];
    const inferred = inferDecisionAndConfidence(`${analysis.llm_decision || ''}\n${analysis.llm_thinking || ''}`);

    // Repair legacy records that fell back to Hold/50 although the raw output contains a clearer recommendation.
    if (analysis.final_decision === 'Hold' && inferred.decision !== 'Hold') {
      analysis.final_decision = inferred.decision;
    }
    if ((analysis.confidence_score == null || Number(analysis.confidence_score) === 50) && inferred.confidence != null) {
      analysis.confidence_score = inferred.confidence;
    }
    if (analysis.key_factors && /Khuyen nghi hien tai\s*:/i.test(analysis.key_factors)) {
      const patchedDecision = analysis.final_decision || 'Hold';
      const patchedConfidence = Math.round(Number(analysis.confidence_score) || 50);
      analysis.key_factors = String(analysis.key_factors).replace(
        /Khuyen nghi hien tai\s*:[^;\n\r]*/i,
        `Khuyen nghi hien tai: ${patchedDecision} voi do tin cay ${patchedConfidence}%`
      );
    }
    const sections = extractStructuredSections(`${analysis.llm_decision || ''}\n${analysis.llm_thinking || ''}`);
    analysis.technical_analysis = sections.technical_analysis;
    analysis.fundamentals = sections.fundamentals;
    analysis.news_sentiment = sections.news_sentiment;
    analysis.conclusion = sections.conclusion;
    analysis.raw_response = analysis.llm_decision || analysis.llm_thinking || '';
    analysis.display_decision = normalizeDisplayDecision(analysis.final_decision);

    res.json({
      success: true,
      has_analysis: true,
      analysis,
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
      ORDER BY ai.prediction_date DESC, ai.inference_id DESC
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
 * POST /api/analysis/colab-url
 * Update Colab API URL at runtime
 */
router.post('/colab-url', (req, res) => {
  try {
    const { url } = req.body;
    aiEngine.setColabApiUrl(url || '');
    res.json({
      success: true,
      colab_url: url || '',
      message: url ? 'Trading-R1 API URL updated' : 'Trading-R1 API URL cleared — model will not work until URL is set',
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
  let connection = null;
  try {
    const symbol = req.params.symbol.toUpperCase();
    const forceRegenerate = ['1', 'true', 'yes'].includes(
      String(req.query.force || '').trim().toLowerCase()
    );
    connection = await pool.getConnection();

    const [assets] = await connection.execute('SELECT asset_id FROM assets WHERE symbol = ?', [
      symbol,
    ]);

    if (!assets.length) {
      connection.release();
      connection = null;
      return res.status(404).json({ error: 'Symbol not found' });
    }

    const assetId = assets[0].asset_id;

    // Reuse today's latest inference by default to avoid unstable UI flips
    // when users click "Analyze Now" multiple times in a short period.
    if (!forceRegenerate) {
      const [latestRows] = await connection.execute(
        `
          SELECT 
            ai.inference_id, ai.prediction_date, ai.final_decision, ai.confidence_score,
            ai.llm_model,
            COALESCE(NULLIF(ai.llm_thinking, ''), ai.llm_decision) AS llm_thinking,
            ai.llm_decision,
            ai.key_factors, a.asset_id
          FROM ai_inferences ai
          JOIN assets a ON ai.asset_id = a.asset_id
          WHERE a.symbol = ?
          ORDER BY ai.inference_id DESC
          LIMIT 1
        `,
        [symbol]
      );

      if (latestRows.length > 0) {
        const latest = latestRows[0];
        const inferred = inferDecisionAndConfidence(`${latest.llm_decision || ''}\n${latest.llm_thinking || ''}`);

        if (latest.final_decision === 'Hold' && inferred.decision !== 'Hold') {
          latest.final_decision = inferred.decision;
        }
        if ((latest.confidence_score == null || Number(latest.confidence_score) === 50) && inferred.confidence != null) {
          latest.confidence_score = inferred.confidence;
        }
        const sections = extractStructuredSections(`${latest.llm_decision || ''}\n${latest.llm_thinking || ''}`);
        latest.technical_analysis = sections.technical_analysis;
        latest.fundamentals = sections.fundamentals;
        latest.news_sentiment = sections.news_sentiment;
        latest.conclusion = sections.conclusion;
        latest.raw_response = latest.llm_decision || latest.llm_thinking || '';
        latest.display_decision = normalizeDisplayDecision(latest.final_decision);

        connection.release();
        connection = null;
        return res.json({
          success: true,
          reused: true,
          message: 'Reused latest analysis. Add ?force=1 to regenerate.',
          analysis: latest,
        });
      }
    }

    connection.release();
    connection = null;

    // Run analysis
    const result = await aiEngine.analyzeSymbol(assetId, symbol);

    if (!result.success) {
      return res.status(500).json({ error: result.error });
    }

    res.json({
      success: true,
      analysis: {
        ...result.inference,
        ...result.analysis,
        model_source: result.model_source,
      },
    });
  } catch (error) {
    if (connection) {
      connection.release();
      connection = null;
    }
    res.status(500).json({ error: error.message });
  }
});

module.exports = router;
