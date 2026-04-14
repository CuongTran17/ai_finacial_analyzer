const pool = require('../config/database');

/**
 * CALCULATOR MODULE
 * Computes technical indicators (adapted for 30-session windows)
 * Uses SMA 7 (weekly trend), EMA 21 (monthly trend), RSI 14, MACD 12/26
 * All NaN/null values are forward-filled with the latest close price.
 */

class CalculatorModule {
  toNumber(value) {
    const n = parseFloat(value);
    return Number.isFinite(n) ? n : null;
  }

  /**
   * Forward-fill: replace any null/NaN with the closest valid value
   * Guarantees no null values in the returned array.
   */
  forwardFill(values) {
    const filled = [];
    let lastValid = null;

    for (const v of values) {
      const num = this.toNumber(v);
      if (num !== null) {
        lastValid = num;
        filled.push(num);
      } else {
        filled.push(lastValid); // forward-fill with last known value
      }
    }

    // Back-fill the beginning if the first values were null
    if (filled[0] === null) {
      const firstValid = filled.find((v) => v !== null);
      for (let i = 0; i < filled.length; i++) {
        if (filled[i] === null) filled[i] = firstValid || 0;
        else break;
      }
    }

    return filled;
  }

  standardDeviation(values) {
    if (!values || values.length < 2) return null;
    const mean = values.reduce((a, b) => a + b, 0) / values.length;
    const variance =
      values.reduce((acc, v) => acc + (v - mean) * (v - mean), 0) / (values.length - 1);
    return Math.sqrt(variance);
  }

  calculateLogReturns(prices) {
    if (!prices || prices.length < 2) return [];

    const returns = [];
    for (let i = 1; i < prices.length; i++) {
      const prev = this.toNumber(prices[i - 1]);
      const current = this.toNumber(prices[i]);
      if (prev && current && prev > 0 && current > 0) {
        returns.push(Math.log(current / prev));
      }
    }

    return returns;
  }

  calculateVolatility(prices, period = 20) {
    const logReturns = this.calculateLogReturns(prices);
    if (logReturns.length < Math.min(period, 5)) return null;

    const recent = logReturns.slice(-Math.min(period, logReturns.length));
    const std = this.standardDeviation(recent);
    if (std === null) return null;

    // Annualized volatility proxy based on daily log returns
    return std * Math.sqrt(252);
  }

  calculateTrailingReturn(prices, horizon) {
    if (!prices || prices.length <= horizon) return null;
    const start = this.toNumber(prices[prices.length - 1 - horizon]);
    const end = this.toNumber(prices[prices.length - 1]);
    if (!start || !end || start === 0) return null;
    return (end - start) / start;
  }

  calculateHistoricalForwardSignals(prices, horizons = [3, 7], volPeriod = 20) {
    const parsed = prices.map((p) => this.toNumber(p)).filter((p) => p && p > 0);
    if (parsed.length < volPeriod + Math.max(...horizons) + 2) {
      return {};
    }

    const signals = {};

    for (const h of horizons) {
      const ratios = [];
      for (let t = volPeriod; t < parsed.length - h; t++) {
        const window = parsed.slice(t - volPeriod, t + 1);
        const vol = this.calculateVolatility(window, Math.min(volPeriod, window.length - 1));
        const start = parsed[t];
        const end = parsed[t + h];
        if (!vol || !start || !end || start === 0) continue;

        const forwardRet = (end - start) / start;
        ratios.push(forwardRet / vol);
      }

      if (ratios.length > 0) {
        signals[h] = ratios.reduce((a, b) => a + b, 0) / ratios.length;
      }
    }

    return signals;
  }

  /**
   * Calculate Simple Moving Average (SMA)
   * Falls back to available data if period > data length
   */
  calculateSMA(prices, period) {
    if (!prices || prices.length === 0) return null;
    const effectivePeriod = Math.min(period, prices.length);
    const slice = prices.slice(-effectivePeriod);
    const sum = slice.reduce((a, b) => a + b, 0);
    return sum / effectivePeriod;
  }

  /**
   * Calculate Relative Strength Index (RSI)
   * Adapts to available data (min 5 periods)
   */
  calculateRSI(prices, period = 14) {
    const effectivePeriod = Math.min(period, prices.length - 1);
    if (effectivePeriod < 3) return null;

    let gains = 0,
      losses = 0;

    for (let i = 1; i <= effectivePeriod; i++) {
      const change = prices[prices.length - i] - prices[prices.length - i - 1];
      if (change > 0) gains += change;
      else losses -= change;
    }

    const avgGain = gains / effectivePeriod;
    const avgLoss = losses / effectivePeriod;
    if (avgLoss === 0) return 100;
    const rs = avgGain / avgLoss;
    const rsi = 100 - 100 / (1 + rs);

    return rsi;
  }

  /**
   * Calculate MACD (Moving Average Convergence Divergence)
   * Uses EMA 12 / EMA 26; if not enough data, falls back gracefully.
   */
  calculateMACD(prices) {
    if (!prices || prices.length < 12) return null;

    const ema12 = this.calculateEMA(prices, Math.min(12, prices.length));
    const ema26 = this.calculateEMA(prices, Math.min(26, prices.length));

    if (ema12 === null || ema26 === null) return null;

    const macd = ema12 - ema26;
    // Signal line: EMA 9 of MACD (simplified as single value here)
    return {
      macd: macd,
      signal: 0, // simplified for 30-session window
      histogram: macd,
    };
  }

  /**
   * Calculate Exponential Moving Average (EMA)
   * Forward-fills if period > data length (uses close price as fallback).
   */
  calculateEMA(prices, period) {
    if (!prices || prices.length === 0) return null;

    const effectivePeriod = Math.min(period, prices.length);
    const k = 2 / (effectivePeriod + 1);
    let ema = prices.slice(0, effectivePeriod).reduce((a, b) => a + b, 0) / effectivePeriod;

    for (let i = effectivePeriod; i < prices.length; i++) {
      ema = prices[i] * k + ema * (1 - k);
    }

    return ema;
  }

  /**
   * Fetch rolling window of data for analysis
   */
  async getAnalysisWindow(assetId, windowDays = 30) {
    try {
      const connection = await pool.getConnection();
      const query = `
        SELECT 
          data_date,
          open_price,
          high_price,
          low_price,
          close_price,
          volume,
          sma_50,
          sma_200,
          rsi_14
        FROM daily_market_data
        WHERE asset_id = ?
        ORDER BY data_date DESC
      `;

      const [data] = await connection.execute(query, [assetId]);
      connection.release();

      // Get last N*2 rows and reverse to ascending order
      return data.slice(0, windowDays * 2).reverse();
    } catch (error) {
      console.error('Error fetching analysis window:', error.message);
      throw error;
    }
  }

  /**
   * Fetch recent news for asset
   */
  async getRecentNews(assetId, dayCount = 7) {
    try {
      const connection = await pool.getConnection();
      const query = `
        SELECT title, summary, source_name, sentiment_score, published_date
        FROM financial_news
        WHERE asset_id = ?
        AND published_date >= DATE_SUB(NOW(), INTERVAL ? DAY)
        ORDER BY published_date DESC
      `;

      const [news] = await connection.execute(query, [assetId, dayCount]);
      connection.release();

      // Return max 10 items
      return news.slice(0, 10);
    } catch (error) {
      console.error('Error fetching recent news:', error.message);
      return [];
    }
  }

  /**
   * Get fundamental data (optional - could integrate more data sources)
   */
  async getFundamentalData(symbol) {
    try {
      const connection = await pool.getConnection();
      const query = `
        SELECT market_cap, sector, industry
        FROM assets
        WHERE symbol = ?
      `;

      const [data] = await connection.execute(query, [symbol]);
      connection.release();

      return data.length ? data[0] : null;
    } catch (error) {
      console.error('Error fetching fundamental data:', error.message);
      return null;
    }
  }

  /**
   * Format data into text blocks for LLM prompt
   * All values are NaN-safe — no null/NaN will appear in the output.
   */
  formatDataForLLM(symbol, marketData, newsItems, fundamentals) {
    const technicalBlock = this.formatTechnicalBlock(symbol, marketData);
    const newsBlock = this.formatNewsBlock(newsItems);
    const fundamentalBlock = this.formatFundamentalBlock(fundamentals);

    return {
      technical: technicalBlock,
      news: newsBlock,
      fundamental: fundamentalBlock,
      full_context: `${technicalBlock}\n\n${newsBlock}\n\n${fundamentalBlock}`,
    };
  }

  /**
   * Format technical data — uses SMA 7 (weekly) & EMA 21 (monthly)
   * All null values are replaced with 'N/A' strings or forward-filled.
   */
  formatTechnicalBlock(symbol, marketData) {
    if (!marketData || marketData.length === 0) return 'No technical data available';

    const latest = marketData[marketData.length - 1];
    const rawPrices = marketData.map((d) => this.toNumber(d.close_price));
    const prices = this.forwardFill(rawPrices);

    if (prices.length === 0 || prices.every((p) => p === null || p === 0))
      return 'No technical data available';

    const latestClose = prices[prices.length - 1];
    const latestVolume = this.toNumber(latest.volume) || 0;

    // Short-term indicators suitable for 30-session window
    const sma7 = this.calculateSMA(prices, 7);
    const ema21 = this.calculateEMA(prices, 21);
    const rsi = this.calculateRSI(prices);
    const macd = this.calculateMACD(prices);
    const vol20 = this.calculateVolatility(prices, Math.min(20, prices.length - 1));

    const trailing3 = this.calculateTrailingReturn(prices, 3);
    const trailing7 = this.calculateTrailingReturn(prices, 7);

    const vol20pct = vol20 ? vol20 : 0.001; // avoid div by zero
    const sharpeLike3 = trailing3 !== null ? trailing3 / vol20pct : null;
    const sharpeLike7 = trailing7 !== null ? trailing7 / vol20pct : null;

    const historicalForwardSignals = this.calculateHistoricalForwardSignals(prices, [3, 7], 15);

    // Trend using EMA 21 (more meaningful for 30 sessions than SMA 200)
    const trend = ema21 && latestClose ? (latestClose > ema21 ? 'UPTREND' : 'DOWNTREND') : 'SIDEWAYS';
    const sma7Pos = sma7 && latestClose ? (latestClose > sma7 ? 'ABOVE' : 'BELOW') : 'N/A';
    const momentum = rsi > 70 ? 'OVERBOUGHT' : rsi < 30 ? 'OVERSOLD' : 'NEUTRAL';

    // Safe format helpers
    const fmt = (v, d = 2) => (v !== null && v !== undefined ? v.toFixed(d) : 'N/A');
    const fmtPct = (v, d = 2) =>
      v !== null && v !== undefined ? (v * 100).toFixed(d) + '%' : 'N/A';

    return `
=== TECHNICAL ANALYSIS ===
Symbol: ${symbol}
Latest Close: $${fmt(latestClose)}
Range (${prices.length}D): $${fmt(Math.min(...prices))} - $${fmt(Math.max(...prices))}

Key Metrics:
- SMA 7 (weekly): $${fmt(sma7)} (Close ${sma7Pos})
- EMA 21 (monthly): $${fmt(ema21)} (Trend: ${trend})
- RSI (14): ${fmt(rsi)} (${momentum})
- MACD (12/26): ${fmt(macd?.macd, 4)}
- Volume: ${latestVolume ? latestVolume.toLocaleString() : 'N/A'} units

Risk-Aware Metrics:
- 20D Volatility (annualized): ${fmtPct(vol20)}
- Trailing Return 3D / Vol20: ${sharpeLike3 !== null ? sharpeLike3.toFixed(4) : 'N/A'}
- Trailing Return 7D / Vol20: ${sharpeLike7 !== null ? sharpeLike7.toFixed(4) : 'N/A'}

Historical Forward Risk-Adjusted Signals (avg):
- Fwd 3D / Vol20: ${historicalForwardSignals[3] !== undefined ? historicalForwardSignals[3].toFixed(4) : 'N/A'}
- Fwd 7D / Vol20: ${historicalForwardSignals[7] !== undefined ? historicalForwardSignals[7].toFixed(4) : 'N/A'}

Last 15 Days: ${prices
      .slice(-15)
      .map((v) => fmt(v))
      .join(', ')}
    `.trim();
  }

  /**
   * Format news data
   */
  formatNewsBlock(newsItems) {
    if (!newsItems || newsItems.length === 0) return 'No recent news available';

    const formattedNews = newsItems
      .slice(0, 5)
      .map((news) => `- "${news.title}" (${news.source_name})`)
      .join('\n');

    return `
=== RECENT NEWS SENTIMENT ===
${formattedNews}
    `.trim();
  }

  /**
   * Format fundamental data
   */
  formatFundamentalBlock(fundamentals) {
    if (!fundamentals) return 'No fundamental data available';

    const cap = this.toNumber(fundamentals.market_cap);
    const capStr = cap ? `$${(cap / 1e9).toFixed(2)}B` : 'N/A';

    return `
=== FUNDAMENTAL INFO ===
Market Cap: ${capStr}
Sector: ${fundamentals.sector || 'N/A'}
Industry: ${fundamentals.industry || 'N/A'}
    `.trim();
  }

  /**
   * Calculate all indicators for a dataset and update database
   * Now stores SMA 7 and EMA 21 in the sma_50 / sma_200 columns
   * (reusing existing columns to avoid schema migration)
   */
  async calculateAndStoreIndicators(assetId) {
    try {
      const connection = await pool.getConnection();

      // Fetch all data for this asset
      const [data] = await connection.execute(
        `SELECT data_id, close_price FROM daily_market_data 
         WHERE asset_id = ? ORDER BY data_date ASC`,
        [assetId]
      );

      const rawPrices = data.map((d) => this.toNumber(d.close_price));
      const prices = this.forwardFill(rawPrices);

      // Calculate indicators for each row
      for (let i = 0; i < data.length; i++) {
        const currentPrices = prices.slice(0, i + 1);

        const sma7 = this.calculateSMA(currentPrices, 7);
        const ema21 = this.calculateEMA(currentPrices, 21);
        const rsi = this.calculateRSI(currentPrices);
        const macd = this.calculateMACD(currentPrices);

        const updateQuery = `
          UPDATE daily_market_data
          SET sma_50 = ?, sma_200 = ?, rsi_14 = ?, 
              macd = ?, macd_signal = ?, macd_histogram = ?
          WHERE data_id = ?
        `;

        await connection.execute(updateQuery, [
          sma7,   // stored in sma_50 column (actually SMA 7)
          ema21,  // stored in sma_200 column (actually EMA 21)
          rsi,
          macd?.macd || null,
          macd?.signal || null,
          macd?.histogram || null,
          data[i].data_id,
        ]);
      }

      connection.release();
      console.log(`✓ Indicators calculated for asset ${assetId} (SMA7, EMA21, RSI14, MACD)`);
    } catch (error) {
      console.error('Error calculating indicators:', error.message);
      throw error;
    }
  }
}

module.exports = new CalculatorModule();
