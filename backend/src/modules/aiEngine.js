const { GoogleGenerativeAI } = require('@google/generative-ai');
const pool = require('../config/database');
const calculator = require('./calculator');

/**
 * AI ENGINE MODULE - Using Google Gemini
 * Sends formatted market data to LLM for analysis
 * Parses response and extracts investment decisions
 */

class AIEngine {
  constructor() {
    this.geminiApiKey = process.env.GEMINI_API_KEY;
    this.client = new GoogleGenerativeAI(this.geminiApiKey);
    this.model = process.env.LLM_MODEL || 'gemini-2.5-flash';
  }

  /**
   * Build the system prompt for the LLM
   */
  buildSystemPrompt(fewShotBlock = '') {
    return `You are an expert financial analyst and stock market strategist. 

Your task is to analyze provided market data (technical indicators, news sentiment, fundamentals) 
and generate a clear, structured investment recommendation.

You MUST be volatility-aware. Use risk-adjusted signals (forward/trailing return divided by 20D volatility) to calibrate confidence.
If volatility is high and signal quality is mixed, reduce confidence.

Confidence calibration rules:
- High confidence (75-95): strong directional alignment + supportive risk-adjusted signals + consistent news/fundamentals.
- Medium confidence (55-74): mixed evidence, partial alignment.
- Low confidence (35-54): weak/contradictory evidence or elevated volatility.

${fewShotBlock}

CRITICAL: You MUST wrap your reasoning process in <think> tags before providing your final decision.

Format your response EXACTLY as follows:

<think>
[Your detailed analysis and reasoning goes here. Think through the technical levels, 
the news sentiment impact, fundamental implications, and risk factors. Show your work.]
</think>

FINAL DECISION: [One of: Strong Buy | Buy | Hold | Sell | Strong Sell]
CONFIDENCE: [0-100]%
KEY_FACTORS: [List 2-3 main reasons for this decision]

Be concise but thorough. Consider both short-term momentum and long-term trends.`;
  }

  async buildFewShotBlock(assetId, symbol, limit = 2) {
    try {
      const connection = await pool.getConnection();

      const query = `
        SELECT
          prediction_date,
          final_decision,
          confidence_score,
          key_factors,
          llm_thinking,
          prediction_accuracy,
          actual_price_next_5d,
          actual_price_next_10d,
          actual_price_next_20d
        FROM ai_inferences
        WHERE asset_id = ?
          AND llm_thinking IS NOT NULL
          AND llm_thinking <> ''
          AND final_decision IS NOT NULL
        ORDER BY
          COALESCE(prediction_accuracy, 0) DESC,
          confidence_score DESC,
          prediction_date DESC
        LIMIT 25
      `;

      const [rows] = await connection.execute(query, [assetId]);
      connection.release();

      if (!rows.length) return '';

      const examples = rows.slice(0, limit).map((row, idx) => {
        const reasoning = String(row.llm_thinking || '')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 380);

        return `Example ${idx + 1} (${symbol}, ${row.prediction_date}):\nDecision=${row.final_decision}; Confidence=${row.confidence_score || 'N/A'}; Accuracy=${row.prediction_accuracy ?? 'N/A'}; Realized5D=${row.actual_price_next_5d ?? 'N/A'}; Realized10D=${row.actual_price_next_10d ?? 'N/A'}; Realized20D=${row.actual_price_next_20d ?? 'N/A'}\nReasoning=${reasoning}\nKeyFactors=${row.key_factors || 'N/A'}`;
      });

      return `Use the following high-quality historical examples as style references (few-shot distillation):\n${examples.join('\n\n')}`;
    } catch (error) {
      console.error('Error building few-shot block:', error.message);
      return '';
    }
  }

  /**
   * Call Gemini API
   */
  async callLLM(userPrompt, fewShotBlock = '') {
    const candidateModels = [
      this.model,
      'gemini-2.5-flash',
      'gemini-2.0-flash',
      'gemini-flash-latest',
    ];
    const uniqueModels = [...new Set(candidateModels.filter(Boolean))];

    const systemPrompt = this.buildSystemPrompt(fewShotBlock);
    const fullPrompt = `${systemPrompt}\n\nUser Request:\n${userPrompt}`;
    let lastError = null;

    for (const modelName of uniqueModels) {
      try {
        const model = this.client.getGenerativeModel({
          model: modelName,
          generationConfig: {
            temperature: parseFloat(process.env.LLM_TEMPERATURE || 0.7),
            maxOutputTokens: parseInt(process.env.LLM_MAX_TOKENS || 2000),
          },
        });

        const result = await model.generateContent(fullPrompt);
        const response = await result.response;
        return response.text();
      } catch (error) {
        lastError = error;
        console.warn(`Gemini model failed (${modelName}): ${error.message}`);
      }
    }

    console.error('Gemini API Error:', lastError?.message || 'Unknown error');
    throw new Error(`LLM API call failed: ${lastError?.message || 'No available Gemini model'}`);
  }

  /**
   * Parse LLM response to extract decision and reasoning
   */
  parseLLMResponse(response) {
    const thinkMatch = response.match(/<think>([\s\S]*?)<\/think>/);
    const thinking = thinkMatch ? thinkMatch[1].trim() : '';

    const decisionMatch = response.match(/FINAL DECISION:\s*([\w\s]+)/);
    const rawDecision = decisionMatch ? decisionMatch[1].trim() : 'Hold';

    const confidenceMatch = response.match(/CONFIDENCE:\s*(\d+)/);
    const confidence = confidenceMatch ? parseInt(confidenceMatch[1]) : 50;

    const factorsMatch = response.match(/KEY_FACTORS:\s*([\s\S]*?)(?=\n\n|$)/);
    const factors = factorsMatch ? factorsMatch[1].trim() : '';

    // Normalize decision
    const decisionMap = {
      'strong buy': 'Strong Buy',
      'strong buy': 'Strong Buy',
      buy: 'Buy',
      hold: 'Hold',
      sell: 'Sell',
      'strong sell': 'Strong Sell',
    };

    const finalDecision =
      decisionMap[rawDecision.toLowerCase()] || 'Hold';

    return {
      thinking,
      decision: finalDecision,
      confidence,
      factors,
      raw_response: response,
    };
  }

  /**
   * Generate analysis for a specific symbol
   */
  async analyzeSymbol(assetId, symbol) {
    try {
      console.log(`[AI Engine] Starting analysis for ${symbol}`);

      // Fetch data
      const marketData = await calculator.getAnalysisWindow(assetId, 15);
      const newsItems = await calculator.getRecentNews(assetId, 7);
      const fundamentals = await calculator.getFundamentalData(symbol);
      const fewShotBlock = await this.buildFewShotBlock(assetId, symbol, 2);

      // Format data for LLM
      const formattedData = calculator.formatDataForLLM(
        symbol,
        marketData,
        newsItems,
        fundamentals
      );

      // Build user prompt
      const userPrompt = `Please analyze the following ${symbol} market data and provide an investment recommendation:\n\n${formattedData.full_context}`;

      // Call LLM
      console.log(`[AI Engine] Calling LLM for ${symbol}...`);
      const llmResponse = await this.callLLM(userPrompt, fewShotBlock);

      // Parse response
      const parsed = this.parseLLMResponse(llmResponse);

      // Store inference in database
      const inference = await this.storeInference(
        assetId,
        userPrompt,
        parsed,
        marketData
      );

      console.log(`✓ Analysis complete for ${symbol}: ${parsed.decision}`);

      return {
        success: true,
        inference: inference,
        analysis: parsed,
      };
    } catch (error) {
      console.error(`✗ Analysis failed for ${symbol}:`, error.message);
      return {
        success: false,
        error: error.message,
      };
    }
  }

  /**
   * Store inference in database
   */
  async storeInference(assetId, prompt, parsed, marketData) {
    try {
      const connection = await pool.getConnection();

      const windowStart = marketData[0].data_date;
      const windowEnd = marketData[marketData.length - 1].data_date;
      const today = new Date().toISOString().split('T')[0];

      const query = `
        INSERT INTO ai_inferences 
        (asset_id, prediction_date, analysis_window_start, analysis_window_end, 
         llm_model, llm_prompt, llm_thinking, llm_decision, final_decision, 
         confidence_score, key_factors)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `;

      const params = [
        assetId,
        today,
        windowStart,
        windowEnd,
        this.model || 'gemini-1.5-pro',
        prompt,
        parsed.thinking || '',
        parsed.raw_response || '',
        parsed.decision || 'Hold',
        parsed.confidence || 50,
        parsed.factors || '',
      ];

      const result = await connection.execute(query, params);

      connection.release();

      return {
        inference_id: result[0].insertId,
        prediction_date: today,
        decision: parsed.decision || 'Hold',
        confidence: parsed.confidence || 50,
        reasoning: parsed.thinking || '',
      };
    } catch (error) {
      console.error('Error storing inference:', error.message);
      throw error;
    }
  }

  /**
   * Get past inferences for comparison
   */
  async getPastInferences(assetId, limit = 10) {
    try {
      const connection = await pool.getConnection();
      const query = `
        SELECT 
          inference_id,
          prediction_date,
          final_decision,
          confidence_score,
          key_factors,
          llm_thinking
        FROM ai_inferences
        WHERE asset_id = ?
        ORDER BY prediction_date DESC
      `;

      const [inferences] = await connection.execute(query, [assetId]);
      connection.release();

      // Return last N items
      return inferences.slice(0, Math.min(limit, 100));
    } catch (error) {
      console.error('Error fetching past inferences:', error.message);
      return [];
    }
  }

  /**
   * Calculate prediction accuracy based on actual price movement
   */
  async calculateAccuracy(inferenceId) {
    try {
      const connection = await pool.getConnection();

      // Fetch the inference
      const [inferences] = await connection.execute(
        'SELECT asset_id, prediction_date, final_decision FROM ai_inferences WHERE inference_id = ?',
        [inferenceId]
      );

      if (!inferences.length) return null;

      const inference = inferences[0];

      // Fetch prices on prediction day and future dates
      const priceQuery = `
        SELECT close_price, data_date
        FROM daily_market_data
        WHERE asset_id = ? AND data_date >= ?
        ORDER BY data_date ASC
        LIMIT 21
      `;

      const [prices] = await connection.execute(priceQuery, [
        inference.asset_id,
        inference.prediction_date,
      ]);

      connection.release();

      if (prices.length < 2) return null;

      const basePrice = prices[0].close_price;
      const priceChange = ((prices[prices.length - 1].close_price - basePrice) / basePrice) * 100;

      // Simple accuracy: did the decision align with price movement?
      let accurate = false;
      switch (inference.final_decision) {
        case 'Strong Buy':
        case 'Buy':
          accurate = priceChange > 0;
          break;
        case 'Strong Sell':
        case 'Sell':
          accurate = priceChange < 0;
          break;
        case 'Hold':
          accurate = Math.abs(priceChange) < 5;
          break;
      }

      return {
        inference_id: inferenceId,
        price_change_percent: priceChange.toFixed(2),
        prediction_accurate: accurate,
        accuracy_rating: accurate ? 'CORRECT' : 'INCORRECT',
      };
    } catch (error) {
      console.error('Error calculating accuracy:', error.message);
      return null;
    }
  }
}

module.exports = new AIEngine();
