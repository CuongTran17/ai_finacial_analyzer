# AI Financial Analyzer

A sophisticated financial analysis system powered by AI (LLM) that automatically analyzes stock market data, technical indicators, and news sentiment to generate investment recommendations.

## Architecture

### Tech Stack
- **Backend**: Node.js + Express
- **Database**: MySQL (Time-series data optimization)
- **Frontend**: HTML/CSS/JavaScript + Lightweight Charts (TradingView)
- **AI**: Google Gemini LLM with structured prompting

### System Modules

#### 1. **Ingestion Module**
- Automated cron jobs to fetch daily market data
- APIs: Yahoo Finance, Finnhub
- Stores OHLCV data and news in MySQL
- Scheduled for market close time (4 PM EST)

#### 2. **Calculator Module**
- Computes technical indicators (SMA 200, MACD, RSI, etc.)
- Extracts 15-day rolling window of data
- Formats data into structured text blocks for LLM
- Aggregates market news

#### 3. **AI Engine**
- Sends formatted market data + news to Google Gemini
- Parses LLM response with `<think>` tags
- Extracts investment decision (Buy/Hold/Sell)
- Stores complete inference history

### Database Schema

#### `assets`
```sql
- asset_id (PK)
- symbol (AAPL, TSLA)
- name (Apple Inc.)
- sector, industry
- created_at, updated_at
```

#### `daily_market_data`
```sql
- data_id (PK)
- asset_id (FK)
- date, open, high, low, close, volume
- sma_200, sma_50, rsi, macd, macd_signal
- created_at, updated_at
```

#### `financial_news`
```sql
- news_id (PK)
- asset_id (FK)
- title, summary, source_url
- sentiment_score, published_date
- created_at
```

#### `ai_inferences`
```sql
- inference_id (PK)
- asset_id (FK)
- prediction_date
- llm_prompt (full context sent)
- llm_thinking (extracted from <think> tags)
- llm_decision (raw model output)
- final_decision (Strong Buy/Buy/Hold/Sell/Strong Sell)
- confidence_score
- created_at, updated_at
```

## Installation

### Prerequisites
- Node.js >= 16
- MySQL >= 5.7
- OpenAI API Key

### Setup Steps

1. **Clone/Navigate to project**
```bash
cd AI-Financial-Analyzer
```

2. **Install dependencies**
```bash
npm install
```

3. **Configure environment**
```bash
cp .env.example .env
# Edit .env with your API keys and DB credentials
```

4. **Initialize database**
```bash
npm run setup-db
npm run seed-db
```

5. **Start server**
```bash
npm start
# or for development with hot-reload
npm run dev
```

Server runs on `http://localhost:5000`

## API Endpoints

### Market Data
- `GET /api/market/:symbol` - Get current data for symbol
- `GET /api/market/:symbol/history?days=100` - Get historical data
- `POST /api/market/ingest` - Manually trigger data ingestion

### AI Analysis
- `GET /api/analysis/:symbol` - Get latest AI inference
- `GET /api/analysis/:symbol/history` - Get past inferences
- `POST /api/analysis/:symbol/generate` - Force new analysis

### Historical Tracking
- `GET /api/backtest/:symbol` - Compare predictions vs actual price movement
- `GET /api/backtest/comparison?from=2024-01-01&to=2024-12-31` - Performance metrics

## Frontend Features

### Market View (Left Panel)
- Interactive candlestick chart (Lightweight Charts)
- Technical indicators overlay (SMA, MACD, RSI)
- Real-time data updates
- Symbol switcher (AAPL/TSLA)

### AI Brain Explorer (Right Panel)
- **Reasoning Display**: Full LLM thinking process (from `<think>` tags)
- **Decision Badge**: Color-coded (Green=BUY, Gray=HOLD, Red=SELL)
- **Confidence Score**: Model certainty percentage
- **Context Info**: Date, timeframe, indicators used

### Backtest Tracker (Bottom Panel)
- Historical prediction vs actual performance
- Win/loss ratio per decision type
- Accuracy metrics
- Timeline comparison

## Usage Workflow

### Daily Operation
1. **4 PM EST** - Cron job triggers
2. **Ingestion** - Fetches latest OHLCV + news
3. **Calculation** - Computes indicators, formats context
4. **AI Analysis** - LLM processes data, generates decision
5. **Storage** - Saves inference + reasoning to DB
6. **UI Update** - Frontend displays new analysis

### Manual Analysis
```bash
curl -X POST http://localhost:5000/api/analysis/AAPL/generate
```

## File Structure
```
AI-Financial-Analyzer/
├── backend/
│   ├── src/
│   │   ├── server.js
│   │   ├── modules/
│   │   │   ├── ingestion.js
│   │   │   ├── calculator.js
│   │   │   └── aiEngine.js
│   │   ├── routes/
│   │   │   ├── market.js
│   │   │   ├── analysis.js
│   │   │   └── backtest.js
│   │   ├── config/
│   │   │   └── database.js
│   │   └── utils/
│   │       ├── logger.js
│   │       └── prompts.js
│   └── scripts/
│       ├── setup-database.js
│       └── seed-database.js
├── frontend/
│   ├── index.html
│   ├── css/
│   │   └── style.css
│   └── js/
│       ├── app.js
│       ├── chart.js
│       └── api.js
├── database/
│   └── schema.sql
└── README.md
```

## Next Steps
1. Run `npm install`
2. Configure `.env` file
3. Run `npm run setup-db`
4. Start with `npm run dev`
5. Visit `http://localhost:5000` in browser

## License
MIT
