#!/usr/bin/env node
/**
 * Export Market Data + News to CSV for Colab Training
 *
 * Exports daily_market_data and financial_news from MySQL into a single CSV
 * that can be uploaded to Colab for training data generation.
 *
 * Run: node backend/src/scripts/export_training_data.js
 * Output: market_data.csv (in project root)
 */

require('dotenv').config();
const pool = require('../config/database');
const fs = require('fs');
const path = require('path');

const OUTPUT_FILE = path.join(__dirname, '../../../market_data.csv');
const MIN_RECOMMENDED_ROWS = 1000;
const TARGET_ROWS = Number(process.env.TRAIN_EXPORT_TARGET_ROWS || 1000);
const MAX_NEWS_PER_ROW = Number(process.env.TRAIN_EXPORT_MAX_NEWS_PER_ROW || 2);
const MAX_NEWS_AGE_DAYS = Number(process.env.TRAIN_EXPORT_MAX_NEWS_AGE_DAYS || 45);
const MIN_NEWS_IMPACT_SCORE = Number(process.env.TRAIN_EXPORT_MIN_NEWS_IMPACT_SCORE || 3);
const NEWS_REPEAT_COOLDOWN_DAYS = Number(
  process.env.TRAIN_EXPORT_NEWS_REPEAT_COOLDOWN_DAYS || 7
);

const HIGH_IMPACT_KEYWORDS = [
  'earnings',
  'guidance',
  'revenue',
  'profit',
  'margin',
  'forecast',
  'downgrade',
  'upgrade',
  'target',
  'sec',
  'lawsuit',
  'acquisition',
  'merger',
  'ai',
  'chip',
  'cloud',
  'iphone',
  'antitrust',
  'rate',
  'fed',
  'inflation',
  'tariff',
  'layoff',
  'buyback',
  'dividend',
  'investigation',
  'fine',
  'approval',
  'ban',
  'partnership',
  'deal',
  'supply chain',
  'guidance cut',
  'guidance raise',
  'beat estimates',
  'miss estimates',
];

const LOW_SIGNAL_PATTERNS = [
  'zacks analyst blog highlights',
  'stock market today',
  'motley fool',
  'top picks',
  'best stocks',
  'is .* a buy now',
  'daily roundup',
  'market wrap',
  'week ahead',
  'opinion',
  'sponsored',
];

const PRICE_IMPACT_SENTIMENT_WORDS = [
  'surge',
  'plunge',
  'jump',
  'slump',
  'rally',
  'selloff',
  'warning',
  'cuts outlook',
  'raises outlook',
  'record high',
  'record low',
];

function cleanText(value = '') {
  return String(value)
    .replace(/\s+/g, ' ')
    .replace(/\|+/g, ' ')
    .trim();
}

function normalizeHeadlineKey(text = '') {
  return cleanText(text)
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseNewsMetadata(item = '') {
  const text = cleanText(item);
  const metaMatch = text.match(/\{sent=([\-\d\.]*);age=([\-]?\d+)\}\s*$/i);
  const sentiment = metaMatch && metaMatch[1] !== '' ? Number(metaMatch[1]) : null;
  const ageDays = metaMatch ? Number(metaMatch[2]) : null;
  const display = text.replace(/\{sent=[\-\d\.]*;age=[\-]?\d+\}\s*$/i, '').trim();
  return {
    display,
    sentiment: Number.isFinite(sentiment) ? sentiment : null,
    ageDays: Number.isFinite(ageDays) ? ageDays : null,
  };
}

function scoreHeadline(item = '') {
  const parsed = parseNewsMetadata(item);
  const normalized = cleanText(parsed.display).toLowerCase();
  if (!normalized) return -999;

  let score = 0;

  for (const kw of HIGH_IMPACT_KEYWORDS) {
    if (normalized.includes(kw)) score += 3;
  }

  for (const kw of PRICE_IMPACT_SENTIMENT_WORDS) {
    if (normalized.includes(kw)) score += 2;
  }

  if (/\d/.test(normalized)) score += 1;
  if (normalized.length >= 50 && normalized.length <= 240) score += 1;

  if (parsed.sentiment != null) {
    const absSent = Math.abs(parsed.sentiment);
    if (absSent >= 0.6) score += 3;
    else if (absSent >= 0.35) score += 2;
    else if (absSent >= 0.2) score += 1;
  }

  if (parsed.ageDays != null) {
    if (parsed.ageDays <= 2) score += 2;
    else if (parsed.ageDays <= 7) score += 1;
    else if (parsed.ageDays > MAX_NEWS_AGE_DAYS) score -= 3;
  }

  for (const pattern of LOW_SIGNAL_PATTERNS) {
    const re = new RegExp(pattern, 'i');
    if (re.test(normalized)) score -= 5;
  }

  return {
    score,
    display: parsed.display,
    ageDays: parsed.ageDays,
  };
}

function selectQualityHeadlines(rawNews = '', maxItems = MAX_NEWS_PER_ROW) {
  if (!rawNews) return '';

  const parts = String(rawNews)
    .split(' | ')
    .map((x) => cleanText(x))
    .filter(Boolean);

  const unique = [];
  const seen = new Set();

  for (const item of parts) {
    const parsed = parseNewsMetadata(item);
    const key = normalizeHeadlineKey(parsed.display);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    unique.push(item);
  }

  const scored = unique
    .map((item) => {
      const { score, display, ageDays } = scoreHeadline(item);
      return { item: display, score, ageDays };
    })
    .filter((x) => x.score >= MIN_NEWS_IMPACT_SCORE)
    .filter((x) => x.ageDays == null || (x.ageDays >= 0 && x.ageDays <= MAX_NEWS_AGE_DAYS))
    .sort((a, b) => b.score - a.score)
    .slice(0, Math.max(0, maxItems));

  return scored.map((x) => x.item).join(' | ');
}

function sampleRowsBySymbol(rows, targetRows) {
  if (!rows.length || rows.length <= targetRows) return rows;

  const bySymbol = new Map();
  for (const row of rows) {
    if (!bySymbol.has(row.symbol)) bySymbol.set(row.symbol, []);
    bySymbol.get(row.symbol).push(row);
  }

  const symbols = Array.from(bySymbol.keys()).sort();
  const baseQuota = Math.floor(targetRows / symbols.length);
  let remainder = targetRows % symbols.length;

  const selected = [];

  for (const symbol of symbols) {
    const symbolRows = bySymbol.get(symbol);
    const quota = baseQuota + (remainder > 0 ? 1 : 0);
    if (remainder > 0) remainder -= 1;

    if (symbolRows.length <= quota) {
      selected.push(...symbolRows);
      continue;
    }

    selected.push(...symbolRows.slice(symbolRows.length - quota));
  }

  return selected;
}

function toIsoDateOnly(value) {
  if (!value) return null;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  return new Date(d.toISOString().split('T')[0]);
}

function daysBetweenDates(a, b) {
  const ms = Math.abs(a.getTime() - b.getTime());
  return Math.floor(ms / (24 * 60 * 60 * 1000));
}

function applyHeadlineCooldown(rows, cooldownDays) {
  if (!rows.length || cooldownDays <= 0) return rows;

  const symbolHistory = new Map();

  return rows.map((row) => {
    const symbol = row.symbol;
    const rowDate = toIsoDateOnly(row.data_date);
    if (!symbolHistory.has(symbol)) symbolHistory.set(symbol, new Map());
    const lastSeenByHeadline = symbolHistory.get(symbol);

    const kept = [];
    const items = String(row.news_headlines || '')
      .split(' | ')
      .map((x) => cleanText(x))
      .filter(Boolean);

    for (const item of items) {
      const key = normalizeHeadlineKey(item);
      if (!key) continue;

      const lastSeen = lastSeenByHeadline.get(key);
      const canUse = !lastSeen || !rowDate || daysBetweenDates(lastSeen, rowDate) >= cooldownDays;

      if (canUse) {
        kept.push(item);
        if (rowDate) {
          lastSeenByHeadline.set(key, rowDate);
        }
      }
    }

    return {
      ...row,
      news_headlines: kept.join(' | '),
    };
  });
}

async function exportData() {
  console.log('🚀 Exporting market data + news from MySQL...');

  try {
    const connection = await pool.getConnection();

    const [newsStats] = await connection.execute(`
      SELECT
        COUNT(*) AS total_news,
        COUNT(DISTINCT asset_id) AS assets_with_news
      FROM financial_news
    `);

    // Query: each row = one trading day for one symbol, with news aggregated
    const query = `
      SELECT
        a.symbol,
        a.name AS company_name,
        a.sector,
        a.industry,
        d.data_date,
        d.open_price,
        d.high_price,
        d.low_price,
        d.close_price,
        d.volume,
        d.sma_50,
        d.sma_200,
        d.rsi_14,
        d.macd,
        (
          SELECT GROUP_CONCAT(news_item SEPARATOR ' | ')
          FROM (
            SELECT
              CONCAT(
                fn.title,
                CASE
                  WHEN fn.summary IS NOT NULL AND fn.summary <> ''
                    THEN CONCAT(' — ', LEFT(fn.summary, 140))
                  ELSE ''
                END,
                CASE
                  WHEN fn.source_name IS NOT NULL AND fn.source_name <> ''
                    THEN CONCAT(' [', fn.source_name, ']')
                  ELSE ''
                END,
                ' {sent=',
                COALESCE(CAST(fn.sentiment_score AS CHAR), ''),
                ';age=',
                TIMESTAMPDIFF(DAY, fn.published_date, d.data_date),
                '}'
              ) AS news_item
            FROM financial_news fn
            WHERE fn.asset_id = a.asset_id
              AND DATE(fn.published_date) <= d.data_date
              AND DATE(fn.published_date) >= DATE_SUB(d.data_date, INTERVAL 365 DAY)
            ORDER BY fn.published_date DESC
            LIMIT 12
          ) recent_news
        ) AS news_headlines
      FROM daily_market_data d
      JOIN assets a ON d.asset_id = a.asset_id
      ORDER BY a.symbol ASC, d.data_date ASC
    `;

    const [rowsRaw] = await connection.execute(query);
    connection.release();

    const rowsProcessed = rowsRaw.map((row) => ({
      ...row,
      news_headlines: selectQualityHeadlines(row.news_headlines),
    }));

    const rowsSampled = sampleRowsBySymbol(rowsProcessed, TARGET_ROWS);
    const rows = applyHeadlineCooldown(rowsSampled, NEWS_REPEAT_COOLDOWN_DAYS);

    if (rows.length === 0) {
      console.log('⚠️  No data found in database!');
      process.exit(1);
    }

    if (rows.length < MIN_RECOMMENDED_ROWS) {
      console.warn(
        `⚠️  Dataset is small (${rows.length} rows). Recommended minimum is ${MIN_RECOMMENDED_ROWS} rows before training export.`
      );
      console.warn('   Suggestion: run historical seeding first -> npm run seed-historical');
    }

    // Write CSV header
    const headers = [
      'symbol', 'company_name', 'sector', 'industry',
      'data_date', 'open_price', 'high_price', 'low_price', 'close_price',
      'volume', 'sma_7', 'ema_21', 'rsi_14', 'macd', 'news_headlines'
    ];

    const csvLines = [headers.join(',')];

    for (const row of rows) {
      const values = [
        row.symbol,
        `"${(row.company_name || '').replace(/"/g, '""')}"`,
        `"${(row.sector || '').replace(/"/g, '""')}"`,
        `"${(row.industry || '').replace(/"/g, '""')}"`,
        row.data_date ? new Date(row.data_date).toISOString().split('T')[0] : '',
        row.open_price || '',
        row.high_price || '',
        row.low_price || '',
        row.close_price || '',
        row.volume || '',
        row.sma_50 || '',    // Actually SMA 7 (reused column)
        row.sma_200 || '',   // Actually EMA 21 (reused column)
        row.rsi_14 || '',
        row.macd || '',
        `"${(row.news_headlines || '').replace(/"/g, '""')}"`,
      ];
      csvLines.push(values.join(','));
    }

    fs.writeFileSync(OUTPUT_FILE, csvLines.join('\n'), 'utf-8');

    // Stats
    const symbols = [...new Set(rows.map(r => r.symbol))];
    const newsCount = rows.filter(r => r.news_headlines).length;
    const rawNewsCount = rowsRaw.filter(r => r.news_headlines).length;
    console.log(`\n✅ Exported ${rows.length} rows to ${OUTPUT_FILE}`);
    console.log(`   Target rows: ${TARGET_ROWS}`);
    console.log(`   Headline cooldown: ${NEWS_REPEAT_COOLDOWN_DAYS} day(s)`);
    console.log(`   Symbols: ${symbols.join(', ')}`);
    console.log(`   DB news rows: ${newsStats[0]?.total_news || 0} | assets with news: ${newsStats[0]?.assets_with_news || 0}`);
    console.log(`   Rows with news: ${newsCount} (raw before filter: ${rawNewsCount})`);
    if ((newsStats[0]?.total_news || 0) === 0) {
      console.warn('   ⚠️ financial_news is empty. Seed or ingest news first, then rerun export.');
    }
    console.log(`\n📤 Upload this file to Google Colab for training.`);

    process.exit(0);
  } catch (error) {
    console.error('❌ Export failed:', error.message);
    process.exit(1);
  }
}

exportData();
