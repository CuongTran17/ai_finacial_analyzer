const axios = require('axios');
const pool = require('../config/database');
const calculator = require('./calculator');

/**
 * AI ENGINE MODULE — Pure Local Architecture (Trading-R1)
 *
 * Connects EXCLUSIVELY to the fine-tuned Qwen2.5-1.5B model
 * served via FastAPI + Ngrok on Google Colab.
 *
 * NO Gemini fallback. The system operates 100% on your custom model.
 */

class AIEngine {
  constructor() {
    this.colabApiUrl = process.env.COLAB_API_URL || '';
    this.analysisWindowDays = parseInt(process.env.ANALYSIS_WINDOW_DAYS || '30');
    this.colabTimeoutMs = parseInt(process.env.COLAB_REQUEST_TIMEOUT_MS || '300000');
    this.colabMaxTokens = parseInt(process.env.COLAB_MAX_TOKENS || '1200');
  }

  // ─── Text normalization helpers ─────────────────────────────────

  normalizeTextForMatch(value = '') {
    return String(value)
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[đĐ]/g, 'd')
      .toLowerCase();
  }

  normalizeDecision(rawDecision = '') {
    const normalized = this.normalizeTextForMatch(rawDecision).trim();
    if (!normalized) return 'Hold';

    if (normalized.includes('strong sell') || normalized.includes('ban manh')) return 'Strong Sell';
    if (normalized.includes('strong buy') || normalized.includes('mua manh')) return 'Strong Buy';
    if (
      normalized.includes('sell') ||
      normalized.includes('ban') ||
      normalized.includes('close') ||
      normalized.includes('dong cua')
    )
      return 'Sell';
    if (normalized.includes('buy') || normalized.includes('mua')) return 'Buy';
    if (
      normalized.includes('hold') ||
      normalized.includes('giu') ||
      normalized.includes('quan sat')
    )
      return 'Hold';

    return 'Hold';
  }

  extractDecisionFromText(response = '') {
    const explicitMatch = String(response).match(
      /(?:FINAL\s*DECISION|RECOMMENDATION|KHUY\s*NGHI|KHUYEN\s*NGHI|QUYET\s*DINH(?:\s*CUOI\s*CUNG)?)\s*[:\-]?\s*([^\n\r<]+)/i
    );
    if (explicitMatch && explicitMatch[1]) {
      return this.normalizeDecision(explicitMatch[1]);
    }

    const normalized = this.normalizeTextForMatch(response);
    if (/strong\s+sell|ban\s+manh/.test(normalized)) return 'Strong Sell';
    if (/strong\s+buy|mua\s+manh/.test(normalized)) return 'Strong Buy';
    if (/\b(sell|close)\b|\bban\b|dong\s*cua/.test(normalized)) return 'Sell';
    if (/\bbuy\b|\bmua\b/.test(normalized)) return 'Buy';
    if (/\bhold\b|\bgiu\b|quan\s*sat/.test(normalized)) return 'Hold';

    return 'Hold';
  }

  extractConfidenceFromText(response = '') {
    const confidenceMatch = String(response).match(
      /(?:CONFIDENCE|DO\s*TIN\s*CAY|DO\s*TIN\s*CO\s*SUAT)\s*[:\-]?\s*(\d{1,3}(?:\.\d+)?)\s*%?/i
    );
    if (!confidenceMatch) return 50;

    const raw = parseFloat(confidenceMatch[1]);
    if (!Number.isFinite(raw)) return 50;

    const scaled = raw <= 1 ? raw * 100 : raw;
    return Math.max(0, Math.min(100, Math.round(scaled)));
  }

  extractFactorsFromText(response = '') {
    const factorsMatch = String(response).match(/KEY_FACTORS:\s*([\s\S]*?)(?:\n\s*[A-Z_ ]+:|$)/i);
    return factorsMatch ? factorsMatch[1].trim() : '';
  }

  selectBestReasoning(thinking = '', rawResponse = '') {
    const shortThinking = String(thinking || '').trim();
    const raw = String(rawResponse || '').trim();

    if (!shortThinking) return raw;
    if (shortThinking.length < 180 && raw.length > shortThinking.length + 120) {
      return raw;
    }
    return shortThinking;
  }

  buildHeuristicFactors(marketData = [], decision = 'Hold', confidence = 50) {
    if (!Array.isArray(marketData) || marketData.length === 0) return '';

    const latest = marketData[marketData.length - 1] || {};
    const close = Number(latest.close_price);
    const sma7 = Number(latest.sma_50);
    const ema21 = Number(latest.sma_200);
    const rsi = Number(latest.rsi_14);
    const macd = Number(latest.macd);

    const factors = [];
    const isSell = /sell/i.test(String(decision || ''));
    const isBuy = /buy/i.test(String(decision || ''));

    if (Number.isFinite(close) && close > 0 && Number.isFinite(ema21) && ema21 > 0) {
      const relation = close >= ema21 ? 'above' : 'below';
      factors.push(
        `Close price (${close.toFixed(2)}) is ${relation} EMA21 (${ema21.toFixed(2)}), a key short-term trend signal.`
      );
    }
    if (Number.isFinite(close) && close > 0 && Number.isFinite(sma7) && sma7 > 0) {
      const relation = close >= sma7 ? 'above' : 'below';
      factors.push(`Price is ${relation} SMA7 (${sma7.toFixed(2)}), indicating near-term momentum.`);
    }
    if (Number.isFinite(rsi) && rsi > 0) {
      if (rsi >= 70) {
        factors.push(`RSI = ${rsi.toFixed(2)} is in overbought territory — risk of correction.`);
      } else if (rsi <= 30) {
        factors.push(`RSI = ${rsi.toFixed(2)} is in oversold territory — potential bounce opportunity.`);
      } else {
        const side = rsi >= 50 ? 'positive' : 'cautious';
        factors.push(`RSI = ${rsi.toFixed(2)} (neutral zone), momentum leans ${side}.`);
      }
    }
    if (Number.isFinite(macd) && macd !== 0) {
      const direction = macd >= 0 ? 'positive' : 'negative';
      factors.push(`MACD = ${macd.toFixed(4)} (${direction}), confirming trend direction.`);
    }

    if (factors.length < 2) {
      if (isSell) {
        factors.push('Short-term signals do not confirm a clear bullish reversal — defensive stance.');
      } else if (isBuy) {
        factors.push('Model favors upside scenario, but risk management is still advised.');
      } else {
        factors.push('Mixed signals — observation mode recommended until confirmation.');
      }
    }
    if (factors.length < 3) {
      factors.push(
        `Current recommendation: ${decision || 'Hold'} with ${Math.round(Number(confidence) || 50)}% confidence.`
      );
    }

    return factors.slice(0, 3).join('; ');
  }

  // ─── System Prompt (Trading-R1 Structured XML) ──────────────────

  buildSystemPrompt() {
    return `You are a professional financial analyst trained in the Trading-R1 methodology.

Your task is to analyze provided market data (technical indicators, news sentiment, fundamentals) 
and generate a clear, structured investment recommendation.

You MUST be volatility-aware. Use risk-adjusted signals (forward/trailing return divided by 20D volatility) to calibrate confidence.

CRITICAL: Structure your reasoning in XML format inside <think> tags.
Include ALL four sections every time.

Format your response EXACTLY as follows:

<think>
<TechnicalAnalysis>
[Analyze price action, moving averages, RSI, MACD, volume, and volatility.
QUOTE SPECIFIC NUMBERS from the data.]
</TechnicalAnalysis>

<Fundamentals>
[Analyze company fundamentals: sector, market cap, competitive advantages.]
</Fundamentals>

<NewsSentiment>
[Analyze recent news headlines and market impact.
QUOTE specific headlines as evidence.]
</NewsSentiment>

<Conclusion>
[Synthesize ALL factors. Weigh bullish vs bearish explicitly. Explain confidence level.]
</Conclusion>
</think>

FINAL DECISION: [One of: Strong Buy | Buy | Hold | Sell | Strong Sell]
CONFIDENCE: [0-100]%
KEY_FACTORS: [List 2-3 main reasons]`;
  }

  // ─── Call Colab/Trading-R1 API (ONLY method) ────────────────────

  async callColabAPI(userPrompt, symbol = 'AAPL') {
    if (!this.colabApiUrl) {
      throw new Error(
        'COLAB_API_URL is not configured. Start your Colab notebook and set the ngrok URL in Settings or .env'
      );
    }

    const url = `${this.colabApiUrl.replace(/\/+$/, '')}/api/analyze`;
    console.log(`[AI Engine] Calling Trading-R1 API at ${url}...`);

    const response = await axios.post(
      url,
      {
        prompt: userPrompt,
        symbol: symbol,
        max_tokens: this.colabMaxTokens,
      },
      {
        timeout: this.colabTimeoutMs,
        headers: {
          'Content-Type': 'application/json',
          'ngrok-skip-browser-warning': 'true',
        },
      }
    );

    if (!response.data || !response.data.success) {
      throw new Error(response.data?.detail || 'Trading-R1 API returned error');
    }

    return response.data;
  }

  // ─── Parse LLM response (XML structure) ─────────────────────────

  parseLLMResponse(response) {
    const thinkMatch = response.match(/<think>([\s\S]*?)(?:<\/think>|$)/i);
    let thinking = thinkMatch ? thinkMatch[1].trim() : '';

    if (!thinking && /<think>/i.test(response)) {
      const afterThink = response.split(/<think>/i)[1] || '';
      const endMarker = afterThink.search(/FINAL DECISION:|CONFIDENCE:|KEY_FACTORS:/i);
      const chunk = endMarker >= 0 ? afterThink.slice(0, endMarker) : afterThink;
      thinking = chunk.replace(/<\/think>/gi, '').trim();
    }

    const techMatch = response.match(
      /<TechnicalAnalysis>([\s\S]*?)(?:<\/TechnicalAnalysis>|<Fundamentals>|<NewsSentiment>|<Conclusion>|FINAL DECISION:|$)/i
    );
    const fundMatch = response.match(
      /<Fundamentals>([\s\S]*?)(?:<\/Fundamentals>|<NewsSentiment>|<Conclusion>|FINAL DECISION:|$)/i
    );
    const newsMatch = response.match(
      /<NewsSentiment>([\s\S]*?)(?:<\/NewsSentiment>|<Conclusion>|FINAL DECISION:|$)/i
    );
    const concMatch = response.match(
      /<Conclusion>([\s\S]*?)(?:<\/Conclusion>|FINAL DECISION:|$)/i
    );

    return {
      thinking,
      decision: this.extractDecisionFromText(response),
      confidence: this.extractConfidenceFromText(response),
      factors: this.extractFactorsFromText(response),
      raw_response: response,
      technical_analysis: techMatch ? techMatch[1].trim() : '',
      fundamentals: fundMatch ? fundMatch[1].trim() : '',
      news_sentiment: newsMatch ? newsMatch[1].trim() : '',
      conclusion: concMatch ? concMatch[1].trim() : '',
    };
  }

  // ─── Main analysis method ───────────────────────────────────────

  async analyzeSymbol(assetId, symbol) {
    try {
      console.log(`[AI Engine] Starting analysis for ${symbol} (Trading-R1 Local)`);

      const marketData = await calculator.getAnalysisWindow(assetId, this.analysisWindowDays);
      const newsItems = await calculator.getRecentNews(assetId, 7);
      const fundamentals = await calculator.getFundamentalData(symbol);

      const formattedData = calculator.formatDataForLLM(symbol, marketData, newsItems, fundamentals);
      const userPrompt = `Please analyze the following ${symbol} market data and provide an investment recommendation:\n\n${formattedData.full_context}`;

      let parsed;
      const modelSource = 'Trading-R1/Qwen2.5-1.5B';

      console.log(`[AI Engine] Calling Trading-R1 API for ${symbol}...`);
      const colabResult = await this.callColabAPI(userPrompt, symbol);
      const fallbackParsed = colabResult.raw_response
        ? this.parseLLMResponse(colabResult.raw_response)
        : {};

      parsed = {
        thinking: this.selectBestReasoning(
          colabResult.thinking || fallbackParsed.thinking || '',
          colabResult.raw_response || ''
        ),
        decision: this.normalizeDecision(
          colabResult.decision ||
            fallbackParsed.decision ||
            this.extractDecisionFromText(colabResult.raw_response || '')
        ),
        confidence: Number(
          colabResult.confidence ??
            fallbackParsed.confidence ??
            this.extractConfidenceFromText(colabResult.raw_response || '')
        ),
        factors: (
          colabResult.factors ||
          fallbackParsed.factors ||
          this.extractFactorsFromText(colabResult.raw_response || '')
        ).trim(),
        raw_response: colabResult.raw_response || '',
        technical_analysis: colabResult.technical_analysis || fallbackParsed.technical_analysis || '',
        fundamentals: colabResult.fundamentals || fallbackParsed.fundamentals || '',
        news_sentiment: colabResult.news_sentiment || fallbackParsed.news_sentiment || '',
        conclusion: colabResult.conclusion || fallbackParsed.conclusion || '',
      };

      if (!String(parsed.thinking || '').trim()) {
        parsed.thinking = String(parsed.raw_response || '').trim();
      }
      if (!String(parsed.factors || '').trim()) {
        parsed.factors = this.buildHeuristicFactors(marketData, parsed.decision, parsed.confidence);
      }

      const inference = await this.storeInference(assetId, userPrompt, parsed, marketData, modelSource);
      console.log(`✓ Analysis complete for ${symbol}: ${parsed.decision} (via ${modelSource})`);

      return {
        success: true,
        inference: inference,
        analysis: parsed,
        model_source: modelSource,
      };
    } catch (error) {
      console.error(`✗ Analysis failed for ${symbol}:`, error.message);
      return {
        success: false,
        error: error.message,
      };
    }
  }

  // ─── Database operations ────────────────────────────────────────

  async storeInference(assetId, prompt, parsed, marketData, modelSource = 'Trading-R1') {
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
        modelSource,
        prompt,
        parsed.thinking || parsed.raw_response || '',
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
        model_source: modelSource,
        technical_analysis: parsed.technical_analysis || '',
        fundamentals: parsed.fundamentals || '',
        news_sentiment: parsed.news_sentiment || '',
        conclusion: parsed.conclusion || '',
      };
    } catch (error) {
      console.error('Error storing inference:', error.message);
      throw error;
    }
  }

  async getPastInferences(assetId, limit = 10) {
    try {
      const connection = await pool.getConnection();
      const query = `
        SELECT 
          inference_id, prediction_date, final_decision, 
          confidence_score, key_factors, llm_thinking, llm_model
        FROM ai_inferences
        WHERE asset_id = ?
        ORDER BY prediction_date DESC
      `;

      const [inferences] = await connection.execute(query, [assetId]);
      connection.release();

      return inferences.slice(0, Math.min(limit, 100));
    } catch (error) {
      console.error('Error fetching past inferences:', error.message);
      return [];
    }
  }

  async calculateAccuracy(inferenceId) {
    try {
      const connection = await pool.getConnection();

      const [inferences] = await connection.execute(
        'SELECT asset_id, prediction_date, final_decision FROM ai_inferences WHERE inference_id = ?',
        [inferenceId]
      );

      if (!inferences.length) return null;

      const inference = inferences[0];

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

      const basePrice = parseFloat(prices[0].close_price);

      const getReturn = (idx) =>
        idx < prices.length ? ((parseFloat(prices[idx].close_price) - basePrice) / basePrice) * 100 : null;

      const ret5d = getReturn(Math.min(5, prices.length - 1));
      const ret10d = getReturn(Math.min(10, prices.length - 1));
      const ret20d = getReturn(Math.min(20, prices.length - 1));

      const endReturn = ret5d || ret10d || ret20d || 0;

      let accurate = false;
      const threshold = 1.0;

      switch (inference.final_decision) {
        case 'Strong Buy':
          accurate = endReturn > 2;
          break;
        case 'Buy':
          accurate = endReturn > 0;
          break;
        case 'Strong Sell':
          accurate = endReturn < -2;
          break;
        case 'Sell':
          accurate = endReturn < 0;
          break;
        case 'Hold':
          accurate = Math.abs(endReturn) < threshold * 3;
          break;
      }

      return {
        inference_id: inferenceId,
        price_change_percent: endReturn.toFixed(2),
        return_5d: ret5d?.toFixed(2) || null,
        return_10d: ret10d?.toFixed(2) || null,
        return_20d: ret20d?.toFixed(2) || null,
        prediction_accurate: accurate,
        accuracy_rating: accurate ? 'CORRECT' : 'INCORRECT',
      };
    } catch (error) {
      console.error('Error calculating accuracy:', error.message);
      return null;
    }
  }

  /**
   * Update Colab API URL at runtime
   */
  setColabApiUrl(url) {
    this.colabApiUrl = url;
    console.log(`[AI Engine] Trading-R1 API URL updated: ${url || '(not set)'}`);
  }
}

module.exports = new AIEngine();
