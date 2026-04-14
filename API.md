# API Documentation

## Base URL

```text
http://localhost:5000/api
```

## Health

### GET /health

Kiem tra trang thai server va ket noi DB.

Response:

```json
{
  "status": "ok",
  "timestamp": "2026-04-06T10:30:00.000Z",
  "database": "connected"
}
```

## Market

### GET /market/:symbol

Lay ban ghi gia moi nhat cua 1 ma.

### GET /market/:symbol/history?days=100

Lay lich su gia theo ngay.

### POST /market/ingest

Trigger ingestion thu cong.

Body:

```json
{
  "symbols": ["AAPL", "TSLA", "MSFT"]
}
```

### POST /market/refresh

Vua ingestion vua tinh lai indicators cho danh sach ma.

## Analysis

### GET /analysis/:symbol

Lay phan tich moi nhat. Neu chua co se tra has_analysis: false.

### GET /analysis/:symbol/history?limit=10

Lay lich su phan tich.

### POST /analysis/:symbol/generate

Tao phan tich moi bang Trading-R1 API.

Mac dinh route nay co the tai su dung inference gan nhat de tranh dao dong UI.
Them ?force=1 de bat buoc regenerate.

### POST /analysis/colab-url

Cap nhat runtime COLAB_API_URL khi app dang chay.

Body:

```json
{
  "url": "https://xxxx-xxx.ngrok-free.app"
}
```

## Backtest

### GET /backtest/:symbol

Lay du lieu so sanh du doan va bien dong gia thuc te.

### GET /backtest/comparison?from=YYYY-MM-DD&to=YYYY-MM-DD

Tong hop thong ke theo khoang thoi gian.

### GET /backtest/performance?symbol=AAPL

Thong ke performance tong quat theo nhom decision.

## Error format

Tat ca loi theo format:

```json
{
  "error": "Error message"
}
```

## Luu y tinh tuong thich du lieu

- sma_50 dang luu SMA7
- sma_200 dang luu EMA21
- Frontend va backend da duoc dong bo theo quy uoc nay
