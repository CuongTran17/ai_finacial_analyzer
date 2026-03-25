const pool = require('../config/database');

/**
 * CALCULATOR MODULE
 * Computes technical indicators and formats data for LLM consumption
 */

class CalculatorModule {
  toNumber(value) {
    const n = parseFloat(value);
    return Number.isFinite(n) ? n : null;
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
    if (logReturns.length < period) return null;

    const recent = logReturns.slice(-period);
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

  calculateHistoricalForwardSignals(prices, horizons = [3, 7, 15], volPeriod = 20) {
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
   */
  calculateSMA(prices, period) {
    if (prices.length < period) return null;
    const slice = prices.slice(-period);
    const sum = slice.reduce((a, b) => a + b, 0);
    return sum / period;
  }

  /**
   * Calculate Relative Strength Index (RSI)
   */
  calculateRSI(prices, period = 14) {
    if (prices.length < period + 1) return null;

    let gains = 0,
      losses = 0;

    for (let i = 1; i <= period; i++) {
      const change = prices[prices.length - i] - prices[prices.length - i - 1];
      if (change > 0) gains += change;
      else losses -= change;
    }

    const avgGain = gains / period;
    const avgLoss = losses / period;
    const rs = avgGain / avgLoss;
    const rsi = 100 - 100 / (1 + rs);

    return rsi;
  }

  /**
   * Calculate MACD (Moving Average Convergence Divergence)
   */
  calculateMACD(prices) {
    if (prices.length < 26) return null;

    const ema12 = this.calculateEMA(prices, 12);
    const ema26 = this.calculateEMA(prices, 26);

    const macd = ema12 - ema26;
    const signalLine = this.calculateEMA(prices.map(() => macd), 9);

    return {
      macd: macd,
      signal: signalLine,
      histogram: macd - signalLine,
    };
  }

  /**
   * Calculate Exponential Moving Average (EMA)
   */
  calculateEMA(prices, period) {
    if (prices.length < period) return null;

    const k = 2 / (period + 1);
    let ema = prices.slice(0, period).reduce((a, b) => a + b, 0) / period;

    for (let i = period; i < prices.length; i++) {
      ema = prices[i] * k + ema * (1 - k);
    }

    return ema;
  }

  /**
   * Fetch 15-day rolling window of data for analysis
   */
  async getAnalysisWindow(assetId, windowDays = 15) {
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
   * Format technical data
   */
  formatTechnicalBlock(symbol, marketData) {
    if (!marketData || marketData.length === 0) return 'No technical data available';

    const latest = marketData[marketData.length - 1];
    const prices = marketData
      .map((d) => this.toNumber(d.close_price))
      .filter((p) => p !== null);

    if (prices.length === 0) return 'No technical data available';

    const latestClose = this.toNumber(latest.close_price);
    const latestVolume = this.toNumber(latest.volume);

    const sma50 = this.calculateSMA(prices, 50);
    const sma200 = this.calculateSMA(prices, 200);
    const rsi = this.calculateRSI(prices);
    const macd = this.calculateMACD(prices);
    const vol20 = this.calculateVolatility(prices, 20);

    const trailing3 = this.calculateTrailingReturn(prices, 3);
    const trailing7 = this.calculateTrailingReturn(prices, 7);
    const trailing15 = this.calculateTrailingReturn(prices, 15);

    const sharpeLike3 = trailing3 !== null && vol20 ? trailing3 / vol20 : null;
    const sharpeLike7 = trailing7 !== null && vol20 ? trailing7 / vol20 : null;
    const sharpeLike15 = trailing15 !== null && vol20 ? trailing15 / vol20 : null;

    const historicalForwardSignals = this.calculateHistoricalForwardSignals(prices, [3, 7, 15], 20);

    const trend = sma200 && latestClose ? (latestClose > sma200 ? 'UPTREND' : 'DOWNTREND') : 'UNKNOWN';
    const momentum = rsi > 70 ? 'OVERBOUGHT' : rsi < 30 ? 'OVERSOLD' : 'NEUTRAL';

    return `
=== TECHNICAL ANALYSIS ===
Symbol: ${symbol}
Latest Close: $${latestClose?.toFixed(2) || 'N/A'}
52-Week Range: $${Math.min(...prices).toFixed(2)} - $${Math.max(...prices).toFixed(2)}

Key Metrics:
- SMA 50: $${sma50?.toFixed(2) || 'N/A'} (Close ${sma50 && latestClose ? (latestClose > sma50 ? 'ABOVE' : 'BELOW') : 'N/A'})
- SMA 200: $${sma200?.toFixed(2) || 'N/A'} (Trend: ${trend})
- RSI (14): ${rsi?.toFixed(2) || 'N/A'} (${momentum})
- MACD: ${macd?.macd?.toFixed(4) || 'N/A'} (Signal: ${macd?.signal?.toFixed(4) || 'N/A'})
- Volume: ${latestVolume ? latestVolume.toLocaleString() : 'N/A'} units

Risk-Aware Metrics:
- 20D Volatility (annualized): ${vol20 ? (vol20 * 100).toFixed(2) + '%' : 'N/A'}
- Trailing Return 3D / Vol20: ${sharpeLike3 !== null ? sharpeLike3.toFixed(4) : 'N/A'}
- Trailing Return 7D / Vol20: ${sharpeLike7 !== null ? sharpeLike7.toFixed(4) : 'N/A'}
- Trailing Return 15D / Vol20: ${sharpeLike15 !== null ? sharpeLike15.toFixed(4) : 'N/A'}

Historical Forward Risk-Adjusted Signals (avg):
- Fwd 3D / Vol20: ${historicalForwardSignals[3] !== undefined ? historicalForwardSignals[3].toFixed(4) : 'N/A'}
- Fwd 7D / Vol20: ${historicalForwardSignals[7] !== undefined ? historicalForwardSignals[7].toFixed(4) : 'N/A'}
- Fwd 15D / Vol20: ${historicalForwardSignals[15] !== undefined ? historicalForwardSignals[15].toFixed(4) : 'N/A'}

Last 15 Days: ${marketData
  .map((d) => this.toNumber(d.close_price))
  .filter((v) => v !== null)
  .slice(-15)
  .map((v) => v.toFixed(2))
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

    return `
=== FUNDAMENTAL INFO ===
Market Cap: $${(fundamentals.market_cap / 1e9).toFixed(2)}B
Sector: ${fundamentals.sector}
Industry: ${fundamentals.industry}
    `.trim();
  }

  /**
   * Calculate all indicators for a dataset and update database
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

      const prices = data.map((d) => this.toNumber(d.close_price));

      // Calculate indicators for each row
      for (let i = 0; i < data.length; i++) {
        const currentPrices = prices.slice(0, i + 1).filter((p) => p !== null);

        const sma50 = this.calculateSMA(currentPrices, 50);
        const sma200 = this.calculateSMA(currentPrices, 200);
        const rsi = this.calculateRSI(currentPrices);
        const macd = this.calculateMACD(currentPrices);

        const updateQuery = `
          UPDATE daily_market_data
          SET sma_50 = ?, sma_200 = ?, rsi_14 = ?, 
              macd = ?, macd_signal = ?, macd_histogram = ?
          WHERE data_id = ?
        `;

        await connection.execute(updateQuery, [
          sma50,
          sma200,
          rsi,
          macd?.macd || null,
          macd?.signal || null,
          macd?.histogram || null,
          data[i].data_id,
        ]);
      }

      connection.release();
      console.log(`✓ Indicators calculated for asset ${assetId}`);
    } catch (error) {
      console.error('Error calculating indicators:', error.message);
      throw error;
    }
  }
}

module.exports = new CalculatorModule();
