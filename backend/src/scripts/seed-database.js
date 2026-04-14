const pool = require('../config/database');
require('dotenv').config();

/**
 * Seed sample data into database
 * Run this after setup-database.js
 */

async function seedDatabase() {
  console.log('Seeding database with sample data...');

  try {
    const connection = await pool.getConnection();

    // 1. Insert sample assets
    const assets = [
      { symbol: 'AAPL', name: 'Apple Inc.', sector: 'Technology', industry: 'Consumer Electronics' },
      { symbol: 'TSLA', name: 'Tesla Inc.', sector: 'Technology', industry: 'Automotive' },
      { symbol: 'MSFT', name: 'Microsoft Corp.', sector: 'Technology', industry: 'Software' },
      { symbol: 'GOOGL', name: 'Alphabet Inc.', sector: 'Technology', industry: 'Internet Services' },
    ];

    console.log('\nInserting assets...');
    for (const asset of assets) {
      try {
        await connection.execute(
          'INSERT INTO assets (symbol, name, sector, industry) VALUES (?, ?, ?, ?) ON DUPLICATE KEY UPDATE name=VALUES(name)',
          [asset.symbol, asset.name, asset.sector, asset.industry]
        );
        console.log(`✓ ${asset.symbol}`);
      } catch (error) {
        console.log(`  ${asset.symbol} (already exists)`);
      }
    }

    // 2. Get asset IDs
    const [assetRows] = await connection.execute('SELECT asset_id, symbol FROM assets');
    const assetMap = {};
    assetRows.forEach((row) => {
      assetMap[row.symbol] = row.asset_id;
    });

    // 3. Insert sample market data (last 30 days)
    console.log('\nInserting sample market data...');

    const symbols = ['AAPL', 'TSLA', 'MSFT', 'GOOGL'];
    const today = new Date();

    for (const symbol of symbols) {
      const assetId = assetMap[symbol];
      let basePrice = Math.random() * 100 + 100; // Random base price 100-200

      for (let i = 30; i > 0; i--) {
        const date = new Date(today);
        date.setDate(date.getDate() - i);
        const dateStr = date.toISOString().split('T')[0];

        // Generate realistic OHLCV data
        const open = basePrice;
        const close = basePrice + (Math.random() - 0.5) * 10;
        const high = Math.max(open, close) + Math.random() * 5;
        const low = Math.min(open, close) - Math.random() * 5;
        const volume = Math.floor(Math.random() * 50000000 + 10000000);

        try {
          await connection.execute(
            `INSERT INTO daily_market_data 
              (asset_id, data_date, open_price, high_price, low_price, close_price, volume)
             VALUES (?, ?, ?, ?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE close_price=VALUES(close_price)`,
            [assetId, dateStr, open, high, low, close, volume]
          );

          basePrice = close; // Update base price for next iteration
        } catch (error) {
          if (!error.message.includes('Duplicate')) {
            console.error(`Error inserting data for ${symbol} on ${dateStr}:`, error.message);
          }
        }
      }

      console.log(`✓ ${symbol} (30 days)`);
    }

    // 4. Insert sample AI inferences
    console.log('\nInserting sample AI inferences...');

    const decisions = ['Buy', 'Hold', 'Sell', 'Strong Buy', 'Strong Sell'];

    for (const symbol of symbols) {
      const assetId = assetMap[symbol];

      for (let i = 10; i > 0; i--) {
        const date = new Date(today);
        date.setDate(date.getDate() - i);
        const dateStr = date.toISOString().split('T')[0];

        const decision = decisions[Math.floor(Math.random() * decisions.length)];
        const confidence = Math.floor(Math.random() * 40 + 60); // 60-100%
        const thinking = `Technical analysis shows ${symbol} trading at support level. Volume is increasing. Sentiment is ${confidence > 70 ? 'bullish' : 'bearish'}.`;
        const factors = `Support level confirmed, Volume surge, Momentum building`;

        try {
          await connection.execute(
            `INSERT INTO ai_inferences 
              (asset_id, prediction_date, final_decision, confidence_score, llm_thinking, key_factors)
             VALUES (?, ?, ?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE final_decision=VALUES(final_decision)`,
            [assetId, dateStr, decision, confidence, thinking, factors]
          );
        } catch (error) {
          if (!error.message.includes('Duplicate')) {
            console.error(`Error inserting inference for ${symbol}:`, error.message);
          }
        }
      }

      console.log(`✓ ${symbol} (10 predictions)`);
    }

    // 5. Insert sample news
    console.log('\nInserting sample financial news...');

    const newsTemplates = [
      { title: '%s reports record earnings', sentiment: 0.8 },
      { title: '%s faces regulatory challenges', sentiment: -0.6 },
      { title: '%s launches new product line', sentiment: 0.7 },
      { title: '%s market share grows', sentiment: 0.75 },
      { title: '%s faces competition', sentiment: -0.5 },
    ];

    for (const symbol of symbols) {
      const assetId = assetMap[symbol];

      for (let i = 0; i < 5; i++) {
        const template = newsTemplates[i];
        const title = template.title.replace('%s', symbol);
        const sentiment = template.sentiment;
        const date = new Date(today);
        date.setDate(date.getDate() - Math.random() * 30);
        const dateStr = date.toISOString().split('T')[0];

        try {
          await connection.execute(
            `INSERT INTO financial_news 
              (asset_id, title, summary, source_name, sentiment_score, published_date)
             VALUES (?, ?, ?, ?, ?, ?)`,
            [assetId, title, title, 'Sample Source', sentiment, dateStr]
          );
        } catch (error) {
          // Ignore duplicates silently
        }
      }

      console.log(`✓ ${symbol} (5 news items)`);
    }

    connection.release();
    console.log('\n✓ Database seeding completed successfully!');
  } catch (error) {
    console.error('Seeding failed:', error.message);
    process.exit(1);
  }
}

seedDatabase();
