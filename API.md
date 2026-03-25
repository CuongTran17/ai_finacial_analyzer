# API Documentation

## Base URL
```
http://localhost:5000/api
```

## Endpoints

### Health Check
```
GET /health
```
**Response:**
```json
{
  "status": "ok",
  "timestamp": "2024-03-25T10:30:00Z",
  "database": "connected"
}
```

---

## Market Data Endpoints

### Get Latest Market Data
```
GET /market/:symbol
```
**Parameters:**
- `symbol` (string): Stock symbol (e.g., AAPL, TSLA)

**Response:**
```json
{
  "success": true,
  "data": {
    "symbol": "AAPL",
    "name": "Apple Inc.",
    "data_date": "2024-03-25",
    "close_price": 150.25,
    "high_price": 151.50,
    "low_price": 149.80,
    "open_price": 150.00,
    "volume": 52000000,
    "sma_50": 148.90,
    "sma_200": 145.30,
    "rsi_14": 65.42,
    "macd": 4.52
  }
}
```

### Get Historical Market Data
```
GET /market/:symbol/history?days=100
```
**Parameters:**
- `symbol` (string): Stock symbol
- `days` (number): Number of days of history (default: 100)

**Response:**
```json
{
  "success": true,
  "count": 100,
  "data": [...]
}
```

### Manual Data Ingestion
```
POST /market/ingest
```
**Request Body:**
```json
{
  "symbols": ["AAPL", "TSLA", "MSFT"]
}
```

**Response:**
```json
{
  "success": true,
  "results": {
    "success": ["AAPL", "TSLA", "MSFT"],
    "failed": []
  }
}
```

---

## AI Analysis Endpoints

### Get Latest Analysis
```
GET /analysis/:symbol
```
**Response:**
```json
{
  "success": true,
  "analysis": {
    "inference_id": 123,
    "prediction_date": "2024-03-25",
    "final_decision": "Buy",
    "confidence_score": 78,
    "llm_thinking": "The price is above SMA 200...",
    "key_factors": "Strong uptrend, positive news sentiment"
  }
}
```

### Get Analysis History
```
GET /analysis/:symbol/history?limit=10
```
**Response:**
```json
{
  "success": true,
  "count": 10,
  "history": [...]
}
```

### Generate New Analysis
```
POST /analysis/:symbol/generate
```
**Response:**
```json
{
  "success": true,
  "analysis": {
    "inference_id": 124,
    "prediction_date": "2024-03-25",
    "decision": "Strong Buy",
    "confidence": 85,
    "reasoning": "..."
  }
}
```

---

## Backtest & Performance Endpoints

### Get Backtest Data
```
GET /backtest/:symbol
```
**Response:**
```json
{
  "success": true,
  "symbol": "AAPL",
  "backtest_data": [
    {
      "inference_id": 123,
      "prediction_date": "2024-03-20",
      "final_decision": "Buy",
      "confidence_score": 78,
      "accuracy": {
        "price_change_percent": "2.5",
        "prediction_accurate": true
      }
    }
  ]
}
```

### Compare Performance Across Period
```
GET /backtest/comparison?from=2024-01-01&to=2024-12-31
```
**Response:**
```json
{
  "success": true,
  "period": {"from": "2024-01-01", "to": "2024-12-31"},
  "comparison": {
    "AAPL": [
      {"final_decision": "Buy", "count": 15, "avg_confidence": 72}
    ]
  }
}
```

---

## Error Responses

All errors follow this format:
```json
{
  "error": "Error message",
  "message": "Detailed error description"
}
```

Common status codes:
- `200`: Success
- `404`: Resource not found
- `500`: Server error
- `503`: Database connection error

---

## Rate Limiting

- No explicit rate limiting on backend
- Use queue for multiple requests
- Respect external API limits:
  - Yahoo Finance: 2000 req/hour
  - Finnhub: 60 req/minute (free)
  - OpenAI: Per account limits

---

## Examples

### Fetch data and generate analysis
```javascript
// Get market data
const market = await fetch('/api/market/AAPL').then(r => r.json());

// Generate analysis
const analysis = await fetch('/api/analysis/AAPL/generate', {
  method: 'POST'
}).then(r => r.json());

// Get backtest data
const backtest = await fetch('/api/backtest/AAPL').then(r => r.json());
```

### Using curl
```bash
# Health check
curl http://localhost:5000/api/health

# Get latest analysis
curl http://localhost:5000/api/analysis/AAPL

# Generate new analysis
curl -X POST http://localhost:5000/api/analysis/AAPL/generate

# Get historical data
curl http://localhost:5000/api/market/AAPL/history?days=50
```
