# AI Financial Analyzer - Setup Guide

Hướng dẫn chi tiết để cài đặt và chạy hệ thống phân tích tài chính AI.

## 📋 Prerequisites / Yêu cầu trước

### System Requirements
- Node.js >= 16.x
- MySQL >= 5.7 hoặc MariaDB >= 10.3
- npm hoặc yarn

### API Keys Cần
1. **Google Gemini API Key** - Để sử dụng Gemini cho phân tích
   - Lấy tại: https://aistudio.google.com/app/apikey

2. **Finnhub API Key** - Để lấy tin tức tài chính
   - Lấy tại: https://finnhub.io/register

3. *Optional* Yahoo Finance API - Dữ liệu giá cổ phiếu

## 🚀 Installation / Cài đặt

### 1. Clone hoặc sao chép dự án

```bash
cd AI-Financial-Analyzer
```

### 2. Cài đặt dependencies

```bash
npm install
```

Output mong đợi:
```
added 120 packages in 2.5s
```

### 3. Cấu hình Environment

```bash
# Tạo file .env từ template
cp .env.example .env
```

**Chỉnh sửa `.env`:**

```env
# MySQL Configuration
DB_HOST=localhost
DB_USER=root
DB_PASSWORD=your_mysql_password
DB_NAME=ai_financial_analyzer
DB_PORT=3306

# Server Configuration
SERVER_PORT=5000
NODE_ENV=development

# API Keys (REQUIRED)
GEMINI_API_KEY=your-gemini-key-here
FINNHUB_API_KEY=your-finnhub-key-here

# LLM Configuration
LLM_MODEL=gemini-1.5-pro
LLM_TEMPERATURE=0.7
LLM_MAX_TOKENS=2000

# Cron Schedule (4 PM EST daily)
CRON_INGESTION_SCHEDULE=0 16 * * *

# Frontend
FRONTEND_URL=http://localhost:3000
```

### 4. Tạo Database

**Option A: Sử dụng npm script**

```bash
npm run setup-db
```

**Option B: Manual (MySQL CLI)**

```bash
mysql -u root -p < database/schema.sql
```

**Option C: MySQL Workbench**
- Mở MySQL Workbench
- File → Open SQL Script
- Chọn `database/schema.sql`
- Click Execute

### 5. Khởi động Server

```bash
# Development mode (with hot-reload)
npm run dev

# Production mode
npm start
```

Expected output:
```
╔══════════════════════════════════════════════════════════════╗
║         AI Financial Analyzer Server Started                 ║
╚══════════════════════════════════════════════════════════════╝

✓ Server running on http://localhost:5000
✓ Frontend available at http://localhost:5000
✓ API docs at http://localhost:5000/api/health

Database: localhost:3306
```

### 6. Truy cập Ứng dụng

Mở trình duyệt và truy cập: **http://localhost:5000**

## 📊 Sử dụng Ứng dụng

### Giao diện Chính

#### **Market View (Bên trái)**
- Hiển thị biểu đồ nến 100 ngày gần nhất
- Chỉ báo kỹ thuật (RSI, SMA 50/200, MACD)
- Thông tin giá hiện tại và khối lượng giao dịch
- Dropdown để chọn mã cổ phiếu (AAPL, TSLA, MSFT, GOOGL)

#### **AI Brain Explorer (Bên phải)**
- **Decision Badge**: Quyết định giao dịch (Strong Buy/Buy/Hold/Sell/Strong Sell)
- **Confidence Score**: Độ tự tin của mô hình (0-100%)
- **AI Reasoning**: Quá trình suy luận chi tiết từ LLM
- **Key Factors**: Các yếu tố chính ảnh hưởng quyết định

#### **Backtest Tracker (Dưới)**
- Lịch sử tất cả các dự đoán trước đó
- Tỷ lệ thắng (Win Rate)
- So sánh dự đoán vs giá thực tế

### API Endpoints

```
# Dữ liệu thị trường
GET  /api/market/:symbol                  - Dữ liệu mới nhất
GET  /api/market/:symbol/history?days=100 - Dữ liệu lịch sử
POST /api/market/ingest                    - Kích hoạt ingestion thủ công

# Phân tích AI
GET  /api/analysis/:symbol                - Phân tích mới nhất
GET  /api/analysis/:symbol/history        - Lịch sử phân tích
POST /api/analysis/:symbol/generate       - Tạo phân tích mới

# Backtest & Performance
GET  /api/backtest/:symbol                - Dữ liệu backtest
GET  /api/backtest/comparison?from=...&to=... - So sánh hiệu suất
GET  /api/backtest/performance            - Thống kê hiệu suất

# Health Check
GET  /api/health                          - Trạng thái server
```

### Cron Jobs Tự động

#### **4 PM EST Hàng ngày**
- Tải dữ liệu OHLCV mới nhất
- Tải tin tức thị trường
- Tính toán các chỉ báo kỹ thuật
- Cập nhật cơ sở dữ liệu

#### **5 PM EST Hàng ngày**
- Chạy phân tích AI cho tất cả các symbols
- Lưu lập luận và quyết định
- Cập nhật giao diện người dùng

## 🔧 Troubleshooting / Xử lý sự cố

### "Cannot connect to database"
```bash
# Kiểm tra MySQL đang chạy
# Windows
mysql -u root -p

# Mac/Linux
mysql -u root -p
```

### "GEMINI_API_KEY is missing"
- Kiểm tra file `.env` có giá trị API key không
- Đảm bảo API key hợp lệ từ https://aistudio.google.com/app/apikey

### "Port 5000 already in use"
```bash
# Thay đổi port trong .env
SERVER_PORT=5001
```

### "Module not found: canvas"
```bash
# Cài đặt lại dependencies
npm install
npm rebuild
```

## 📈 Data Flow / Luồng Dữ liệu

```
1. INGESTION (4 PM)
   Yahoo Finance API → Market Data (OHLCV)
   Finnhub API → Financial News
   ↓
   Store in MySQL (daily_market_data, financial_news)

2. CALCULATION
   Read 15-day rolling window
   Calculate SMA 50/200, RSI, MACD
   Format data into text blocks
   ↓
   Store indicators in database

3. AI ANALYSIS (5 PM)
   Formatted data + News → OpenAI GPT-4 API
   ↓
   Parse response (extract <think> tags)
   Extract decision: Strong Buy/Buy/Hold/Sell/Strong Sell
   ↓
   Store in ai_inferences table

4. FRONTEND DISPLAY
   React to user interactions
   Fetch latest analysis
   Display chart + AI reasoning
   Show backtest performance
```

## 🎓 Các thành phần chính

### Backend Modules

#### **Ingestion Module** (`backend/src/modules/ingestion.js`)
- Tải dữ liệu từ Yahoo Finance
- Tải tin tức từ Finnhub
- Lưu vào MySQL

#### **Calculator Module** (`backend/src/modules/calculator.js`)
- Tính SMA, RSI, MACD
- Format dữ liệu cho LLM
- Lấy dữ liệu cửa sổ 15 ngày

#### **AI Engine** (`backend/src/modules/aiEngine.js`)
- Gửi prompt đến OpenAI
- Parse phản hồi LLM
- Lưu inference vào database

### Database Schema

```
assets (Mã cổ phiếu)
  ├── symbol (AAPL, TSLA)
  └── name, sector, industry, market_cap

daily_market_data (Dữ liệu giá hàng ngày)
  ├── date, open, high, low, close, volume
  ├── sma_50, sma_200, rsi_14, macd
  └── created_at, updated_at

financial_news (Tin tức thị trường)
  ├── title, summary, source
  ├── sentiment_score
  └── published_date

ai_inferences (Quyết định AI)
  ├── prediction_date
  ├── llm_prompt, llm_thinking, llm_decision
  ├── final_decision (Strong Buy/Buy/Hold/Sell/Strong Sell)
  ├── confidence_score
  └── key_factors
```

## 💡 Best Practices

1. **API Key Security**
   - Không commit `.env` file
   - Sử dụng environment variables trong production
   - Rotate API keys định kỳ

2. **Database Optimization**
   - Indexes được tạo trên `symbol`, `date`, `asset_date`
   - Retention policy cho news (giữ 7 ngày gần nhất)
   - Archive inferences cũ sau 3 tháng

3. **API Rate Limiting**
   - Yahoo Finance: 2000 requests/hour
   - Finnhub: 60 requests/minute (free tier)
   - OpenAI: Theo giá định

4. **Error Handling**
   - Cron jobs có try-catch để avoid failures
   - Logging tất cả errors vào console
   - Retry mechanism cho API calls

## 📝 Customization / Tùy chỉnh

### Thêm mã cổ phiếu mới

```js
// Thêm vào database
INSERT INTO assets (symbol, name, sector, industry) 
VALUES ('AMZN', 'Amazon', 'Consumer Cyclical', 'Retail');

// Thêm vào frontend dropdown (index.html)
<option value="AMZN">AMZN - Amazon</option>

// Thêm vào cron jobs (server.js)
const symbols = ['AAPL', 'TSLA', 'MSFT', 'GOOGL', 'AMZN'];
```

### Thay đổi khoảng phân tích

File: `backend/src/modules/calculator.js`
```js
// Mặc định: 15 ngày
async getAnalysisWindow(assetId, windowDays = 15) {
  // Thay đổi 15 thành số ngày mong muốn
}
```

### Tùy chỉnh LLM Prompt

File: `backend/src/modules/aiEngine.js`
```js
buildSystemPrompt() {
  return `// Tùy chỉnh prompt ở đây`;
}
```

## 🚀 Production Deployment

### Environment Setup
```bash
NODE_ENV=production
DB_HOST=your-mysql-server.com
OPENAI_API_KEY=sk-prod-key
...
```

### Using PM2 (Process Manager)
```bash
npm install -g pm2

# Create ecosystem.config.js
pm2 start backend/src/server.js --name "ai-analyzer"
pm2 save
pm2 startup
```

### Docker (Optional)
```dockerfile
FROM node:18
WORKDIR /app
COPY . .
RUN npm ci --only=production
EXPOSE 5000
CMD ["npm", "start"]
```

## 📞 Support & Questions

Nếu gặp vấn đề:
1. Kiểm tra `.env` configuration
2. Xem log console cho error messages
3. Đảm bảo MySQL đang chạy
4. Kiểm tra API keys hợp lệ

---

**Happy analyzing! 📊🚀**
