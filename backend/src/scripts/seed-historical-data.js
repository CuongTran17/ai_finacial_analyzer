#!/usr/bin/env node

require('dotenv').config();
const axios = require('axios');
const pool = require('../config/database');
const calculator = require('../modules/calculator');

const YAHOO_FINANCE_URL = 'https://query1.finance.yahoo.com';
const DEFAULT_SYMBOLS = ['AAPL', 'TSLA', 'MSFT', 'GOOGL'];
const RANGE = '2y';
const INTERVAL = '1d';

const REQUEST_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
  Accept: 'application/json,text/plain,*/*',
  'Accept-Language': 'en-US,en;q=0.9',
};

function toIsoDateFromUnixSeconds(timestamp) {
  return new Date(timestamp * 1000).toISOString().split('T')[0];
}

function isFiniteNumber(value) {
  return Number.isFinite(Number(value));
}

function normalizeCandle(timestamp, quote, index) {
  const open = quote.open?.[index];
  const high = quote.high?.[index];
  const low = quote.low?.[index];
  const close = quote.close?.[index];
  const volume = quote.volume?.[index];

  if (
    !isFiniteNumber(open) ||
    !isFiniteNumber(high) ||
    !isFiniteNumber(low) ||
    !isFiniteNumber(close) ||
    !isFiniteNumber(volume)
  ) {
    return null;
  }

  return {
    data_date: toIsoDateFromUnixSeconds(timestamp),
    open_price: Number(open),
    high_price: Number(high),
    low_price: Number(low),
    close_price: Number(close),
    volume: Math.max(0, Math.trunc(Number(volume))),
  };
}

async function fetchHistoricalCandles(symbol) {
  const response = await axios.get(`${YAHOO_FINANCE_URL}/v8/finance/chart/${symbol}`, {
    params: {
      interval: INTERVAL,
      range: RANGE,
      includePrePost: false,
      events: 'div,splits',
    },
    headers: REQUEST_HEADERS,
    timeout: 15000,
  });

  const result = response?.data?.chart?.result?.[0];
  const timestamps = result?.timestamp || [];
  const quote = result?.indicators?.quote?.[0];

  if (!result || !quote || timestamps.length === 0) {
    return [];
  }

  const candles = [];
  for (let i = 0; i < timestamps.length; i++) {
    const candle = normalizeCandle(timestamps[i], quote, i);
    if (candle) candles.push(candle);
  }

  return candles;
}

async function getAssetId(symbol) {
  const connection = await pool.getConnection();
  try {
    const [rows] = await connection.execute('SELECT asset_id FROM assets WHERE symbol = ?', [symbol]);
    if (!rows.length) return null;
    return rows[0].asset_id;
  } finally {
    connection.release();
  }
}

async function upsertHistoricalData(assetId, candles) {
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

  let writeCount = 0;
  try {
    for (const candle of candles) {
      await connection.execute(query, [
        assetId,
        candle.data_date,
        candle.open_price,
        candle.high_price,
        candle.low_price,
        candle.close_price,
        candle.volume,
      ]);
      writeCount += 1;
    }
  } finally {
    connection.release();
  }

  return writeCount;
}

async function main() {
  const symbols = process.argv.slice(2).map((s) => s.toUpperCase()).filter(Boolean);
  const targetSymbols = symbols.length ? symbols : DEFAULT_SYMBOLS;

  console.log('============================================================');
  console.log('Historical Seed: Yahoo Finance -> MySQL');
  console.log('Range:', RANGE, '| Interval:', INTERVAL);
  console.log('Symbols:', targetSymbols.join(', '));
  console.log('============================================================\n');

  const results = {
    success: [],
    failed: [],
    totalRowsWritten: 0,
  };

  for (const symbol of targetSymbols) {
    try {
      console.log(`Fetching ${symbol} (${RANGE}) ...`);
      const assetId = await getAssetId(symbol);
      if (!assetId) {
        console.warn(`  Skipped ${symbol}: symbol not found in assets table.`);
        results.failed.push(symbol);
        continue;
      }

      const candles = await fetchHistoricalCandles(symbol);
      if (!candles.length) {
        console.warn(`  Skipped ${symbol}: no valid historical candles returned.`);
        results.failed.push(symbol);
        continue;
      }

      const writeCount = await upsertHistoricalData(assetId, candles);
      results.totalRowsWritten += writeCount;
      console.log(`  Stored ${writeCount} OHLCV rows for ${symbol}.`);

      console.log(`  Calculating indicators for ${symbol} ...`);
      await calculator.calculateAndStoreIndicators(assetId);
      console.log(`  Indicators updated for ${symbol}.`);

      results.success.push(symbol);
    } catch (error) {
      console.error(`  Failed ${symbol}: ${error.message}`);
      results.failed.push(symbol);
    }
  }

  console.log('\n============================================================');
  console.log('Historical seed completed.');
  console.log(`Success: ${results.success.length} | Failed: ${results.failed.length}`);
  console.log(`Rows written (insert/update): ${results.totalRowsWritten}`);
  if (results.failed.length) {
    console.log('Failed symbols:', results.failed.join(', '));
  }
  console.log('============================================================');

  await pool.end();
  process.exit(results.failed.length ? 1 : 0);
}

main().catch(async (error) => {
  console.error('Fatal error in historical seed:', error.message);
  try {
    await pool.end();
  } catch (e) {
    // ignore close error
  }
  process.exit(1);
});
