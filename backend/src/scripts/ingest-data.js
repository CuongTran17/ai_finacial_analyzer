const ingestion = require('../modules/ingestion');
const calculator = require('../modules/calculator');
const pool = require('../config/database');
require('dotenv').config();

/**
 * Fetch real market data from Yahoo Finance
 * Run this to pull actual stock data instead of sample data
 */

async function fetchRealData() {
  console.log('Fetching real market data from Yahoo Finance...\n');

  try {
    const symbols = ['AAPL', 'TSLA', 'MSFT', 'GOOGL'];

    // 1. Ingest market data
    console.log('📊 Fetching OHLCV data...');
    const results = await ingestion.ingestData(symbols);
    console.log('✓ Market data fetched:', results);

    // 2. Calculate technical indicators
    console.log('\n📈 Calculating technical indicators...');
    const connection = await pool.getConnection();

    for (const symbol of symbols) {
      try {
        const [assets] = await connection.execute(
          'SELECT asset_id FROM assets WHERE symbol = ?',
          [symbol]
        );

        if (assets.length > 0) {
          const assetId = assets[0].asset_id;
          await calculator.calculateAndStoreIndicators(assetId);
          console.log(`✓ ${symbol} indicators calculated`);
        }
      } catch (error) {
        console.error(`✗ Error for ${symbol}:`, error.message);
      }
    }

    connection.release();

    // 3. Fetch news
    console.log('\n📰 Fetching financial news...');
    for (const symbol of symbols) {
      try {
        const news = await ingestion.fetchFinancialNews(symbol);
        console.log(`✓ ${symbol} news fetched (${news.length} items)`);
      } catch (error) {
        console.error(`✗ Error fetching news for ${symbol}:`, error.message);
      }
    }

    console.log('\n✅ Real data ingestion completed!');
    console.log('Visit http://localhost:5000 to see live data');
  } catch (error) {
    console.error('Data fetch failed:', error.message);
    process.exit(1);
  }
}

fetchRealData();
