const axios = require('axios');
const pool = require('../config/database');

/**
 * INGESTION MODULE
 * Fetches market data from external APIs and stores in MySQL
 * Scheduled to run daily at market close (4 PM EST)
 */

class IngestionModule {
  constructor() {
    this.finnhubKey = process.env.FINNHUB_API_KEY;
    this.yahooFinanceUrl = 'https://query1.finance.yahoo.com';
    this.httpHeaders = {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
      Accept: 'application/json,text/plain,*/*',
      'Accept-Language': 'en-US,en;q=0.9',
    };
  }

  /**
   * Fetch daily OHLCV data from Yahoo Finance
   */
  async fetchOHLCVData(symbol) {
    try {
      const response = await axios.get(`${this.yahooFinanceUrl}/v8/finance/chart/${symbol}`, {
        params: {
          interval: '1d',
          range: '1mo',
          includePrePost: false,
          events: 'div,splits',
        },
        headers: this.httpHeaders,
        timeout: 10000,
      });

      const result = response?.data?.chart?.result?.[0];
      const quote = result?.indicators?.quote?.[0];
      if (!result || !quote) return null;

      const opens = quote.open || [];
      const highs = quote.high || [];
      const lows = quote.low || [];
      const closes = quote.close || [];
      const volumes = quote.volume || [];

      const lastValidIndex = [...closes]
        .map((v, i) => ({ v, i }))
        .filter((x) => Number.isFinite(x.v))
        .map((x) => x.i)
        .pop();

      if (lastValidIndex === undefined) return null;

      const ts = result.timestamp?.[lastValidIndex];
      const dataDate = ts
        ? new Date(ts * 1000).toISOString().split('T')[0]
        : new Date().toISOString().split('T')[0];

      return {
        symbol: symbol,
        open: opens[lastValidIndex] || 0,
        high: highs[lastValidIndex] || 0,
        low: lows[lastValidIndex] || 0,
        close: closes[lastValidIndex] || 0,
        volume: volumes[lastValidIndex] || 0,
        date: dataDate,
      };
    } catch (error) {
      console.error(`Error fetching OHLCV data for ${symbol}:`, error.message);
      return null;
    }
  }

  /**
   * Fetch financial news from Finnhub
   */
  async fetchFinancialNews(symbol) {
    try {
      const response = await axios.get('https://finnhub.io/api/v1/company-news', {
        params: {
          symbol: symbol,
          from: new Date(Date.now() - 7 * 24 * 60 * 60 * 1000)
            .toISOString()
            .split('T')[0],
          to: new Date().toISOString().split('T')[0],
          token: this.finnhubKey,
        },
        timeout: 5000,
      });

      return response.data.slice(0, 10).map((news) => ({
        title: news.headline,
        summary: news.summary,
        source: news.source,
        url: news.url,
        sentiment: 0, // Default sentiment, should be calculated separately
        published_date: new Date(news.datetime * 1000),
      }));
    } catch (error) {
      console.error(`Error fetching news for ${symbol}:`, error.message);
      return [];
    }
  }

  /**
   * Store OHLCV data in database
   */
  async storeMarketData(assetId, marketData) {
    try {
      const connection = await pool.getConnection();
      const query = `
        INSERT INTO daily_market_data 
        (asset_id, data_date, open_price, high_price, low_price, close_price, volume)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON DUPLICATE KEY UPDATE
        open_price = VALUES(open_price),
        high_price = VALUES(high_price),
        low_price = VALUES(low_price),
        close_price = VALUES(close_price),
        volume = VALUES(volume),
        updated_at = CURRENT_TIMESTAMP
      `;

      const result = await connection.execute(query, [
        assetId,
        marketData.date,
        marketData.open,
        marketData.high,
        marketData.low,
        marketData.close,
        marketData.volume,
      ]);

      connection.release();
      return result;
    } catch (error) {
      console.error('Error storing market data:', error.message);
      throw error;
    }
  }

  /**
   * Store news in database
   */
  async storeNews(assetId, newsItems) {
    try {
      const connection = await pool.getConnection();
      const query = `
        INSERT INTO financial_news 
        (asset_id, title, summary, source_name, source_url, published_date)
        VALUES (?, ?, ?, ?, ?, ?)
      `;

      for (const news of newsItems) {
        await connection.execute(query, [
          assetId,
          news.title.substring(0, 500),
          news.summary.substring(0, 5000),
          news.source.substring(0, 100),
          news.url,
          news.published_date,
        ]);
      }

      connection.release();
    } catch (error) {
      console.error('Error storing news:', error.message);
      throw error;
    }
  }

  /**
   * Main ingestion function - called by cron job
   */
  async ingestData(symbols = ['AAPL', 'TSLA']) {
    console.log(`[Ingestion] Starting data ingestion for ${symbols.join(', ')}`);
    const results = { success: [], failed: [] };

    for (const symbol of symbols) {
      try {
        // Get asset ID
        const connection = await pool.getConnection();
        const [assets] = await connection.execute('SELECT asset_id FROM assets WHERE symbol = ?', [symbol]);
        connection.release();

        if (!assets.length) {
          console.warn(`Asset ${symbol} not found in database`);
          results.failed.push(symbol);
          continue;
        }

        const assetId = assets[0].asset_id;

        // Fetch and store market data
        const marketData = await this.fetchOHLCVData(symbol);
        if (marketData) {
          await this.storeMarketData(assetId, marketData);
          console.log(`✓ Market data stored for ${symbol}`);
        }

        // Fetch and store news
        const news = await this.fetchFinancialNews(symbol);
        if (news.length > 0) {
          await this.storeNews(assetId, news);
          console.log(`✓ ${news.length} news items stored for ${symbol}`);
        }

        results.success.push(symbol);
      } catch (error) {
        console.error(`✗ Ingestion failed for ${symbol}:`, error.message);
        results.failed.push(symbol);
      }
    }

    console.log(`[Ingestion] Completed. Success: ${results.success.length}, Failed: ${results.failed.length}`);
    return results;
  }
}

module.exports = new IngestionModule();
